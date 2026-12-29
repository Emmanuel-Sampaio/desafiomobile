import React, { useState, useEffect, useRef } from 'react';
import { View, Text, TextInput, FlatList, StyleSheet, TouchableOpacity, Image, PermissionsAndroid, Platform, Modal, Button, Alert } from 'react-native';
import { NativeStackScreenProps } from '@react-navigation/native-stack';
import AsyncStorage from '@react-native-async-storage/async-storage';
import AudioRecorderPlayer, { AudioEncoderAndroidType } from 'react-native-audio-recorder-player';
import RNFS from 'react-native-fs';
import Sound from 'react-native-sound';
import {launchCamera} from 'react-native-image-picker';
import { conexaoAtual } from '../bluetooth/conexao';
import { PacoteChat } from '../bluetooth/protocolo';
import { lerArquivo, salvarArquivo } from '../midia';
import { RootStackParamList } from '../types/navigation';

type Props = NativeStackScreenProps<RootStackParamList, 'Chat'>;

type Mensagem = {
  id: string;
  texto: string;
  deviceId: string;
  timestamp: number;
  isSent: boolean;
  status?: 'enviando' | 'enviada' | 'falhou';
  audioPath?: string;
  imageUri?: string;
};

// Uma instância só: ela guarda se há gravação em andamento, e recriá-la a cada
// renderização fazia o stopRecorder() não parar nada.
const audioRecorderPlayer = new AudioRecorderPlayer();

// Voz em qualidade de telefone: cerca de 240 KB por minuto.
const AUDIO_PARA_BLUETOOTH = {
  AudioEncoderAndroid: AudioEncoderAndroidType.AAC,
  AudioSamplingRateAndroid: 16000,
  AudioEncodingBitRateAndroid: 32000,
  AudioChannelsAndroid: 1,
};

// O Android falha ao encerrar gravações curtas demais.
const GRAVACAO_MINIMA_MS = 1000;

const novoId = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

const ChatScreen: React.FC<Props> = ({ route }) => {
  const { device } = route.params;
  const [conexao] = useState(conexaoAtual);
  const [conectado, setConectado] = useState(conexao?.estaAberta() ?? false);
  const [mensagem, setMensagem] = useState('');
  const [historico, setHistorico] = useState<Mensagem[]>([]);
  const [historicoCarregado, setHistoricoCarregado] = useState(false);
  const storageKey = `chatHistory_${device.address}`;
  const [modalVisible, setModalVisible] = useState(false);
  const inicioGravacao = useRef(0);

  useEffect(() => {
    const loadMessages = async () => {
      try {
        const savedMessages = await AsyncStorage.getItem(storageKey);
        if (savedMessages) {
          const salvas: Mensagem[] = JSON.parse(savedMessages).map(
            (item: Mensagem) =>
              // O app fechou no meio do envio.
              item.status === 'enviando' ? { ...item, status: 'falhou' } : item,
          );
          setHistorico(prev => [...salvas, ...prev]);
        }
        setHistoricoCarregado(true);
      } catch (error) {
        console.error('Erro ao carregar mensagens:', error);
      }
    };

    loadMessages();
  }, [storageKey]);

  useEffect(() => {
    // Salvar antes de carregar apagaria o histórico.
    if (!historicoCarregado) {
      return;
    }

    const saveMessages = async () => {
      try {
        await AsyncStorage.setItem(storageKey, JSON.stringify(historico));
      } catch (error) {
        console.error('Erro ao salvar mensagens:', error);
      }
    };

    saveMessages();
  }, [historico, historicoCarregado, storageKey]);

  useEffect(() => {
    if (!conexao) {
      return;
    }

    const receberMensagem = async (pacote: PacoteChat) => {
      const novaMensagem: Mensagem = {
        id: novoId(),
        texto: '',
        deviceId: device.address,
        timestamp: pacote.timestamp,
        isSent: false,
      };

      try {
        if (pacote.type === 'text') {
          novaMensagem.texto = pacote.content;
        } else {
          const uri = await salvarArquivo(pacote.type, novaMensagem.id, pacote.content);
          if (pacote.type === 'image') {
            novaMensagem.imageUri = uri;
          } else {
            novaMensagem.audioPath = uri;
          }
        }
      } catch (error) {
        console.error('Erro ao salvar arquivo recebido:', error);
        novaMensagem.texto = '⚠️ Não foi possível salvar o arquivo recebido';
      }

      setHistorico(prev => [...prev, novaMensagem]);
    };

    conexao.aoReceber(receberMensagem);
    conexao.aoCair(() => setConectado(false));
    // A conexão pode ter caído entre a tela inicial e esta.
    setConectado(conexao.estaAberta());

    return () => {
      conexao.aoReceber(null);
      conexao.aoCair(null);
      conexao.fechar();
    };
  }, [conexao, device.address]);

  useEffect(() => {
    return () => {
      audioRecorderPlayer.stopRecorder().catch(() => {});
    };
  }, []);

  // A mensagem aparece na hora, mas só vira "enviada" depois que o Bluetooth
  // aceita o envio. Qualquer erro fica visível nela.
  const enviar = async (
    novaMensagem: Mensagem,
    type: PacoteChat['type'],
    content: string,
  ) => {
    setHistorico(prev => [...prev, { ...novaMensagem, status: 'enviando' }]);

    let status: Mensagem['status'] = 'enviada';
    try {
      if (!conexao) {
        throw new Error('Não há conexão Bluetooth.');
      }
      await conexao.enviar({ type, content, timestamp: novaMensagem.timestamp });
    } catch (error) {
      console.warn('Erro ao enviar via Bluetooth:', error);
      status = 'falhou';
    }

    setHistorico(prev =>
      prev.map(item => (item.id === novaMensagem.id ? { ...item, status } : item)),
    );
  };

  const criarMensagem = (): Mensagem => ({
    id: novoId(),
    texto: '',
    deviceId: device.address,
    timestamp: Date.now(),
    isSent: true,
  });

  const enviarMensagem = async () => {
    if (mensagem.trim() === '') {
      return;
    }
    setMensagem('');
    await enviar({ ...criarMensagem(), texto: mensagem }, 'text', mensagem);
  };

  // Envia o conteúdo do arquivo: o caminho dele só existe neste celular.
  const enviarArquivo = async (type: 'image' | 'audio', uri: string) => {
    try {
      const base64 = await lerArquivo(uri);
      const novaMensagem = criarMensagem();
      const copia = await salvarArquivo(type, novaMensagem.id, base64);
      if (type === 'image') {
        novaMensagem.imageUri = copia;
      } else {
        novaMensagem.audioPath = copia;
      }
      await enviar(novaMensagem, type, base64);
    } catch (error) {
      Alert.alert(
        'Não foi possível enviar',
        error instanceof Error ? error.message : 'Erro ao ler o arquivo.',
      );
    }
  };

  const formatDate = (timestamp: number) => {
    return new Date(timestamp).toLocaleTimeString('pt-BR', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  };

  const formatRelativeDate = (timestamp: number) => {
    const today = new Date();
    const messageDate = new Date(timestamp);

    today.setHours(0, 0, 0, 0);
    messageDate.setHours(0, 0, 0, 0);

    const diffTime = today.getTime() - messageDate.getTime();
    const diffDays = Math.floor(diffTime / (1000 * 60 * 60 * 24));

    if (diffDays === 0) return 'Hoje';
    if (diffDays === 1) return 'Ontem';
    if (diffDays === 2) return 'Anteontem';
    if (diffDays < 7) return `${diffDays} dias atrás`;
    return messageDate.toLocaleDateString('pt-BR', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    });
  };

  const solicitarPermissaoAudio = async () => {
    if (Platform.OS === 'android') {
      const granted = await PermissionsAndroid.request(
        PermissionsAndroid.PERMISSIONS.RECORD_AUDIO,
      );
      return granted === PermissionsAndroid.RESULTS.GRANTED;
    }
    return true;
  };

  const iniciarGravacao = async () => {
    const permissao = await solicitarPermissaoAudio();
    if (!permissao) {
      return;
    }

    try {
      // Um arquivo por gravação, para uma não sobrescrever a outra.
      await audioRecorderPlayer.startRecorder(
        `${RNFS.CachesDirectoryPath}/gravacao-${Date.now()}.mp4`,
        AUDIO_PARA_BLUETOOTH,
      );
      inicioGravacao.current = Date.now();
      setModalVisible(true);
    } catch (error) {
      console.warn('Erro ao iniciar gravação:', error);
      Alert.alert('Erro', 'Não foi possível gravar o áudio.');
    }
  };

  const pararGravacao = async () => {
    const falta = GRAVACAO_MINIMA_MS - (Date.now() - inicioGravacao.current);
    if (falta > 0) {
      await new Promise<void>(resolve => setTimeout(resolve, falta));
    }
    return audioRecorderPlayer.stopRecorder();
  };

  const cancelarEnvioAudio = async () => {
    setModalVisible(false);
    try {
      await pararGravacao();
    } catch (error) {
      console.warn('Erro ao cancelar gravação:', error);
    }
  };

  const enviarAudio = async () => {
    setModalVisible(false);
    try {
      const caminho = await pararGravacao();
      await enviarArquivo('audio', caminho);
    } catch (error) {
      console.warn('Erro ao parar gravação:', error);
      Alert.alert('Erro', 'Não foi possível concluir a gravação.');
    }
  };

  const reproduzirAudio = (path: string) => {
    const sound = new Sound(path, '', (error) => {
      if (error) {
        console.log('Erro ao carregar áudio', error);
        return;
      }
      sound.play((success) => {
        if (!success) {
          console.log('Erro na reprodução do áudio');
        }
        sound.release();
      });
    });
  };

  const mensagensOrdenadas = [...historico].sort((a, b) => a.timestamp - b.timestamp);

  const renderMensagem = ({ item, index }: { item: Mensagem; index: number }) => {
    const showDate =
      index === 0 ||
      new Date(mensagensOrdenadas[index - 1].timestamp).getDate() !== new Date(item.timestamp).getDate();
  
    return (
      <View>
        {showDate && (
          <View style={styles.dateSeparator}>
            <Text style={styles.dateSeparatorText}>{formatRelativeDate(item.timestamp)}</Text>
          </View>
        )}
        <View
          style={[
            styles.messageContainer,
            item.isSent ? styles.sentMessage : styles.receivedMessage,
          ]}
        >
          <View
            style={[
              styles.messageBubble,
              item.isSent ? styles.sentBubble : styles.receivedBubble,
            ]}
          >
            
            {item.imageUri ? (
              <Image 
                source={{ uri: item.imageUri }} 
                style={styles.imageMessage} 
                resizeMode="cover"
              />
            ) : (
              <Text style={styles.messageText}>{item.texto}</Text>
            )}
  
            
            {item.audioPath && (
              <TouchableOpacity onPress={() => reproduzirAudio(item.audioPath || '')}>
                <Text style={styles.audioLink}>▶️ Ouvir Áudio</Text>
              </TouchableOpacity>
            )}
  
            
            <Text
              style={[
                styles.timestamp,
                item.isSent ? styles.sentTimestamp : styles.receivedTimestamp,
              ]}
            >
              {formatDate(item.timestamp)}
              {item.status === 'enviando' && ' · enviando...'}
            </Text>
            {item.status === 'falhou' && (
              <Text style={styles.falha}>⚠️ Não enviada</Text>
            )}
          </View>
        </View>
      </View>
    );
  };

  const solicitarPermissaoCamera = async () => {
    if (Platform.OS === 'android') {
      const granted = await PermissionsAndroid.request(
        PermissionsAndroid.PERMISSIONS.CAMERA,
      );
      return granted === PermissionsAndroid.RESULTS.GRANTED;
    }
    return true;
  };

  const abrirCamera = async () => {
    const permissao = await solicitarPermissaoCamera();
    if (!permissao) return;
  
    const options = {
      mediaType: 'photo' as const,
      includeBase64: false,
      saveToPhotos: false,
      cameraType: 'back' as const,
      // Reduz a foto: o Bluetooth clássico é lento.
      maxWidth: 1280,
      maxHeight: 1280,
      quality: 0.6 as const,
    };
  
    launchCamera(options, (response) => {
      if (response.didCancel) {
        console.log('Usuário cancelou a câmera');
      } else if (response.errorMessage) {
        console.log('Erro na câmera: ', response.errorMessage);
      } else if (response.assets && response.assets[0]?.uri) {
        const fotoUri = response.assets[0].uri;
        if (fotoUri) {
          enviarArquivo('image', fotoUri);
        } else {
          console.log('URI da foto é inválido');
        }
      }
    });
  };

  return (
    <View style={styles.container}>
      <Text style={styles.titulo}>{device.name}</Text>
      {!conectado && (
        <Text style={styles.desconectado}>
          Desconectado. Volte e conecte de novo para enviar mensagens.
        </Text>
      )}

      <FlatList
        data={mensagensOrdenadas}
        keyExtractor={(item) => item.id}
        renderItem={renderMensagem}
        contentContainerStyle={styles.flatListContent}
        inverted={false}
/>

      <View style={styles.inputContainer}>
        <TextInput
          style={styles.input}
          placeholder="Digite sua mensagem"
          value={mensagem}
          onChangeText={setMensagem}
          onSubmitEditing={enviarMensagem}
          editable={conectado}
        />
        <TouchableOpacity
          style={[styles.sendButton, (!conectado || !mensagem.trim()) && styles.disabledButton]}
          onPress={enviarMensagem}
          disabled={!conectado || !mensagem.trim()}
        >
          <Image source={require('../../assets/send.png')} style={styles.sendIcon} />
        </TouchableOpacity>
        <TouchableOpacity onPress={abrirCamera} disabled={!conectado}>
          <Image source={require('../../assets/camm.png')} style={styles.camButton} />
        </TouchableOpacity>
        <TouchableOpacity onPress={iniciarGravacao} disabled={!conectado}>
          <Image source={require('../../assets/mic.png')} style={styles.micButton} />
        </TouchableOpacity>
      </View>

      <Modal visible={modalVisible} transparent animationType="slide" onRequestClose={cancelarEnvioAudio}>
        <View style={styles.modalOverlay}>
          <View style={styles.modalContent}>
            <Text style={styles.modalText}>Gravando... Toque em Enviar ao terminar.</Text>
            <View style={styles.modalButtons}>
              <Button title="Cancelar" onPress={cancelarEnvioAudio} color="red" />
              <Button title="Enviar" onPress={enviarAudio} color="green" />
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    padding: 16,
    backgroundColor: '#f5f5f5',
  },
  titulo: {
    fontSize: 20,
    fontWeight: 'bold',
    marginBottom: 20,
    textAlign: 'center',
    color: '#333',
  },
  desconectado: {
    textAlign: 'center',
    color: '#B00020',
    marginBottom: 12,
  },
  falha: {
    fontSize: 12,
    marginTop: 2,
    color: '#B00020',
    textAlign: 'right',
  },
  flatListContent: {
    paddingBottom: 16,
  },
  messageContainer: {
    marginBottom: 8,
    maxWidth: '80%',
  },
  sentMessage: {
    alignSelf: 'flex-end',
    alignItems: 'flex-end',
  },
  receivedMessage: {
    alignSelf: 'flex-start',
    alignItems: 'flex-start',
  },
  messageBubble: {
    padding: 12,
    borderRadius: 16,
  },
  sentBubble: {
    backgroundColor: '#DCF8C6',
    borderTopRightRadius: 4,
  },
  receivedBubble: {
    backgroundColor: '#ECECEC',
    borderTopLeftRadius: 4,
  },
  messageText: {
    fontSize: 16,
    color: '#000',
  },
  timestamp: {
    fontSize: 12,
    marginTop: 4,
    color: '#666',
  },
  sentTimestamp: {
    textAlign: 'right',
  },
  receivedTimestamp: {
    textAlign: 'left',
  },
  inputContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 8,
    borderTopWidth: 1,
    borderTopColor: '#eee',
  },
  input: {
    flex: 1,
    borderWidth: 1,
    borderColor: '#ddd',
    borderRadius: 24,
    paddingHorizontal: 16,
    paddingVertical: 10,
    fontSize: 16,
    marginRight: 8,
  },
  sendButton: {
    width: 48,
    height: 48,
    borderRadius: 24,
    justifyContent: 'center',
    alignItems: 'center',
  },
  disabledButton: {
    opacity: 0.5,
  },
  sendIcon: {
    width: 30,
    height: 30,
  },
  camButton: {
    width: 30,
    height: 30,
    marginHorizontal: 5,
  },
  micButton: {
    width: 30,
    height: 30,
    marginHorizontal: 5,
  },
  audioLink: {
    color: 'blue',
    fontSize: 14,
    marginTop: 5,
  },
  modalOverlay: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: 'rgba(0, 0, 0, 0.5)',
  },
  modalContent: {
    backgroundColor: 'white',
    padding: 20,
    borderRadius: 10,
    width: 300,
    alignItems: 'center',
  },
  modalText: {
    fontSize: 18,
    marginBottom: 20,
  },
  modalButtons: {
    flexDirection: 'row',
    justifyContent: 'space-around',
    width: '100%',
  },
  dateSeparator: {
    alignItems: 'center',
    marginVertical: 8,
  },
  dateSeparatorText: {
    fontSize: 14,
    fontStyle: 'italic',
    color: '#888',
  },
  imageMessage: {
    width: 200,
    height: 200,
    borderRadius: 8,
    marginVertical: 5,
  },
});

export default ChatScreen;

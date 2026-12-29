import RNFS from 'react-native-fs';

// Bluetooth clássico é lento; acima disso o envio demoraria demais.
const TAMANHO_MAXIMO_BYTES = 1024 * 1024;

const EXTENSAO = {image: 'jpg', audio: 'mp4'};

const semPrefixo = (uri: string) => uri.replace(/^file:\/+/, '/');

export const lerArquivo = async (uri: string): Promise<string> => {
  const caminho = semPrefixo(uri);
  const {size} = await RNFS.stat(caminho);
  if (Number(size) > TAMANHO_MAXIMO_BYTES) {
    throw new Error('O arquivo passa de 1 MB, o limite para envio.');
  }
  return RNFS.readFile(caminho, 'base64');
};

// Guarda a mídia na pasta do app, para o histórico não depender do cache.
export const salvarArquivo = async (
  tipo: 'image' | 'audio',
  id: string,
  base64: string,
): Promise<string> => {
  const caminho = `${RNFS.DocumentDirectoryPath}/${id}.${EXTENSAO[tipo]}`;
  await RNFS.writeFile(caminho, base64, 'base64');
  return `file://${caminho}`;
};

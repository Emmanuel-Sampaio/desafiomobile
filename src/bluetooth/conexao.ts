import {DeviceEventEmitter} from 'react-native';
import BluetoothClassic, {
  BluetoothDevice,
} from 'react-native-bluetooth-classic';
import {codificar, decodificar, Pacote, PacoteChat} from './protocolo';

const PRAZO_APERTO_DE_MAO_MS = 5000;

export class Conexao {
  readonly nome: string;
  readonly address: string;

  private aberta = true;
  private assinaturas: {remove: () => void}[];
  private fila: PacoteChat[] = [];
  private ouvinteMensagem: ((pacote: PacoteChat) => void) | null = null;
  private ouvinteQueda: (() => void) | null = null;
  private concluirAperto: (() => void) | null = null;
  private falharAperto: ((erro: Error) => void) | null = null;

  constructor(private device: BluetoothDevice) {
    this.nome = device.name;
    this.address = device.address;
    this.assinaturas = [
      device.onDataReceived(evento => this.receber(evento.data)),
      // Queda do canal de dados. A biblioteca emite este evento, mas não
      // oferece um método para assiná-lo.
      DeviceEventEmitter.addListener(
        `DEVICE_DISCONNECTED@${device.address}`,
        () => this.cair(),
      ),
      // Queda do Bluetooth como um todo (aparelho longe ou desligado).
      DeviceEventEmitter.addListener('DEVICE_DISCONNECTED', evento => {
        if (evento?.address === device.address) {
          this.cair();
        }
      }),
    ];
  }

  estaAberta() {
    return this.aberta;
  }

  // Os dois lados se apresentam. Sem resposta, quem atendeu não foi este app:
  // quando ninguém está aguardando, a biblioteca pode acabar conectada a outro
  // serviço do Android e informar sucesso.
  async apertarMaos(): Promise<void> {
    let prazo: ReturnType<typeof setTimeout> | undefined;
    const resposta = new Promise<void>((resolve, reject) => {
      this.concluirAperto = resolve;
      this.falharAperto = reject;
      prazo = setTimeout(
        () => reject(new Error('O outro celular não respondeu.')),
        PRAZO_APERTO_DE_MAO_MS,
      );
    });

    try {
      await Promise.all([resposta, this.enviarOla()]);
    } finally {
      clearTimeout(prazo);
      this.concluirAperto = null;
      this.falharAperto = null;
    }
  }

  // Rejeita se não conseguir enviar: quem chama decide o que mostrar.
  async enviar(pacote: Pacote): Promise<void> {
    if (!this.aberta) {
      throw new Error('A conexão foi encerrada.');
    }
    const enviado = await this.device.write(codificar(pacote), 'ascii');
    if (!enviado) {
      throw new Error('O Bluetooth não aceitou a mensagem.');
    }
  }

  // O que chegar antes de a tela do chat abrir fica na fila e é entregue aqui.
  aoReceber(ouvinte: ((pacote: PacoteChat) => void) | null) {
    this.ouvinteMensagem = ouvinte;
    if (ouvinte) {
      this.fila.splice(0).forEach(ouvinte);
    }
  }

  aoCair(ouvinte: (() => void) | null) {
    this.ouvinteQueda = ouvinte;
  }

  async fechar(): Promise<void> {
    if (!this.aberta) {
      return;
    }
    this.encerrar();
    try {
      await this.device.disconnect();
    } catch {
      // Já estava desconectado.
    }
  }

  private async enviarOla() {
    await this.enviar({type: 'hello'});
    // Dados que chegaram antes do onDataReceived ficam parados na biblioteca.
    while (this.aberta && (await this.device.available()) > 0) {
      const linha = await this.device.read();
      if (!linha) {
        break;
      }
      this.receber(String(linha));
    }
  }

  private receber(linha: string) {
    const pacote = decodificar(linha);
    if (!pacote) {
      console.warn('Mensagem Bluetooth ignorada: formato desconhecido');
    } else if (pacote.type === 'hello') {
      this.concluirAperto?.();
    } else if (this.ouvinteMensagem) {
      this.ouvinteMensagem(pacote);
    } else {
      this.fila.push(pacote);
    }
  }

  private cair() {
    if (!this.aberta) {
      return;
    }
    this.encerrar();
    this.falharAperto?.(new Error('A conexão caiu.'));
    this.ouvinteQueda?.();
  }

  private encerrar() {
    this.aberta = false;
    this.assinaturas.forEach(assinatura => assinatura.remove());
  }
}

let atual: Conexao | null = null;

export const conexaoAtual = () => atual;

const abrir = async (device: BluetoothDevice): Promise<Conexao> => {
  const conexao = new Conexao(device);
  try {
    await conexao.apertarMaos();
  } catch (erro) {
    await conexao.fechar();
    throw erro;
  }
  atual = conexao;
  return conexao;
};

// Lado que liga. O outro celular precisa estar em aguardarConexao().
export const conectar = async (address: string): Promise<Conexao> => {
  await atual?.fechar();
  return abrir(await BluetoothClassic.connectToDevice(address));
};

type Espera = {
  resolve: (conexao: Conexao | null) => void;
  reject: (erro: unknown) => void;
};

let espera: Espera | null = null;
let escutando = false;

// Lado que atende. Resolve com null se a espera for cancelada.
export const aguardarConexao = async (): Promise<Conexao | null> => {
  cancelarEspera();
  await atual?.fechar();
  return new Promise((resolve, reject) => {
    espera = {resolve, reject};
    escutar();
  });
};

// Não usamos cancelAccept() aqui: nesta versão da biblioteca, cancelar deixa a
// thread nativa em loop infinito. A escuta segue aberta e é reaproveitada; se
// alguém conectar depois do cancelamento, a conexão é encerrada.
export const cancelarEspera = () => {
  espera?.resolve(null);
  espera = null;
};

const escutar = async () => {
  if (escutando) {
    return;
  }
  escutando = true;

  let device: BluetoothDevice;
  try {
    device = await BluetoothClassic.accept({});
  } catch (erro) {
    // A thread nativa já terminou; isto só libera a próxima tentativa.
    await BluetoothClassic.cancelAccept().catch(() => {});
    escutando = false;
    espera?.reject(erro);
    espera = null;
    return;
  }
  escutando = false;

  const atendida = espera;
  if (!atendida) {
    await device.disconnect().catch(() => {});
    return;
  }

  try {
    const conexao = await abrir(device);
    if (espera === atendida) {
      atendida.resolve(conexao);
    } else {
      await conexao.fechar(); // cancelada durante o aperto de mão
    }
  } catch (erro) {
    atendida.reject(erro);
  } finally {
    if (espera === atendida) {
      espera = null;
    }
  }
};

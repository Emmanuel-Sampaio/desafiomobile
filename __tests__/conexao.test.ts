// Dois celulares simulados. O simulador copia o que a parte nativa da
// react-native-bluetooth-classic faz: ASCII, blocos, delimitador "\n", dados
// retidos sem ouvinte e "sucesso" ao conectar em quem não está aguardando.
import {EventEmitter} from 'events';

type ModuloConexao = typeof import('../src/bluetooth/conexao');

const BLOCO = 990;

class Celular {
  eventos = new EventEmitter();
  atender: ((outro: Celular) => void) | null = null;
  par: Celular | null = null;
  buffer = '';
  ouvinte: ((evento: {data: string}) => void) | null = null;
  escutas = 0;
  app: ModuloConexao;

  constructor(readonly address: string, rede: Map<string, Celular>) {
    rede.set(address, this);

    const bluetooth = {
      connectToDevice: async (alvo: string) => {
        const outro = rede.get(alvo)!;
        if (outro.atender) {
          this.ligar(outro);
          outro.ligar(this);
          outro.atender(this);
          outro.atender = null;
        }
        return this.device(alvo);
      },
      accept: () =>
        new Promise(resolve => {
          this.escutas++;
          this.atender = outro => resolve(this.device(outro.address));
        }),
      cancelAccept: async () => true,
    };

    let app: ModuloConexao;
    jest.isolateModules(() => {
      jest.doMock('react-native', () => ({
        DeviceEventEmitter: {
          addListener: (nome: string, fn: (e: any) => void) => {
            this.eventos.on(nome, fn);
            return {remove: () => this.eventos.off(nome, fn)};
          },
        },
      }));
      jest.doMock('react-native-bluetooth-classic', () => ({
        __esModule: true,
        default: bluetooth,
      }));
      app = require('../src/bluetooth/conexao');
    });
    this.app = app!;
  }

  ligar(outro: Celular) {
    this.par = outro;
    this.buffer = '';
  }

  receberBytes(bytes: Buffer) {
    this.buffer += bytes.toString('ascii');
    while (this.ouvinte && this.buffer.includes('\n')) {
      this.ouvinte({data: this.lerLinha()!});
    }
  }

  lerLinha() {
    const fim = this.buffer.indexOf('\n');
    if (fim < 0) {
      return null;
    }
    const linha = this.buffer.slice(0, fim);
    this.buffer = this.buffer.slice(fim + 1);
    return linha;
  }

  cair() {
    const outro = this.par;
    this.par = null;
    if (outro) {
      this.eventos.emit(`DEVICE_DISCONNECTED@${outro.address}`, {});
    }
  }

  device(address: string) {
    return {
      name: address,
      address,
      onDataReceived: (fn: any) => {
        this.ouvinte = fn;
        return {remove: () => (this.ouvinte = null)};
      },
      available: async () => this.buffer.split('\n').length - 1,
      read: async () => this.lerLinha(),
      write: async (dados: string) => {
        const bytes = Buffer.from(dados, 'utf8');
        for (let i = 0; i < bytes.length; i += BLOCO) {
          this.par?.receberBytes(bytes.subarray(i, i + BLOCO));
        }
        return true;
      },
      disconnect: async () => {
        const outro = this.par;
        this.par = null;
        outro?.cair();
        return true;
      },
    };
  }
}

const criarPar = () => {
  const rede = new Map<string, Celular>();
  return {ana: new Celular('ANA', rede), beto: new Celular('BETO', rede)};
};

const conectados = async () => {
  const {ana, beto} = criarPar();
  const espera = beto.app.aguardarConexao();
  await new Promise(setImmediate);
  const deAna = await ana.app.conectar('BETO');
  const deBeto = (await espera)!;
  return {ana, beto, deAna, deBeto};
};

const texto = (content: string) =>
  ({type: 'text', content, timestamp: 1} as const);

afterEach(() => jest.useRealTimers());

test('mensagens vão e voltam entre os dois celulares', async () => {
  const {deAna, deBeto} = await conectados();
  const emAna: string[] = [];
  const emBeto: string[] = [];
  deAna.aoReceber(p => emAna.push(p.content));
  deBeto.aoReceber(p => emBeto.push(p.content));

  await deAna.enviar(texto('Oi, você não vem? 👋'));
  await deBeto.enviar(texto('Já estou aí'));

  expect(emBeto).toEqual(['Oi, você não vem? 👋']);
  expect(emAna).toEqual(['Já estou aí']);
});

test('arquivo grande chega inteiro, mesmo dividido em blocos', async () => {
  const {deAna, deBeto} = await conectados();
  const recebidos: string[] = [];
  deBeto.aoReceber(p => recebidos.push(p.content));
  const foto = Buffer.alloc(200 * 1024, 7).toString('base64');

  await deAna.enviar({type: 'image', content: foto, timestamp: 1});

  expect(recebidos).toEqual([foto]);
});

test('mensagem que chega antes de o chat abrir não se perde', async () => {
  const {deAna, deBeto} = await conectados();
  await deAna.enviar(texto('cedo'));

  const recebidos: string[] = [];
  deBeto.aoReceber(p => recebidos.push(p.content));

  expect(recebidos).toEqual(['cedo']);
});

test('não diz "conectado" quando o outro lado não está aguardando', async () => {
  jest.useFakeTimers();
  const {ana} = criarPar();
  const tentativa = expect(ana.app.conectar('BETO')).rejects.toThrow(
    'não respondeu',
  );
  await jest.advanceTimersByTimeAsync(5000);
  await tentativa;
  expect(ana.app.conexaoAtual()).toBeNull();
});

test('enviar depois da queda falha, e a queda é avisada', async () => {
  const {deAna, deBeto} = await conectados();
  const avisoQueda = jest.fn();
  deBeto.aoCair(avisoQueda);

  await deAna.fechar();

  expect(avisoQueda).toHaveBeenCalledTimes(1);
  await expect(deBeto.enviar(texto('oi'))).rejects.toThrow('encerrada');
});

test('cancelar a espera e esperar de novo reaproveita a escuta', async () => {
  const {ana, beto} = criarPar();
  const cancelada = beto.app.aguardarConexao();
  await new Promise(setImmediate);
  beto.app.cancelarEspera();
  await expect(cancelada).resolves.toBeNull();

  const espera = beto.app.aguardarConexao();
  await new Promise(setImmediate);
  await ana.app.conectar('BETO');

  expect((await espera)?.address).toBe('ANA');
  expect(beto.escutas).toBe(1);
});

test('dá para reconectar depois de sair da conversa', async () => {
  const {ana, beto, deAna} = await conectados();
  await deAna.fechar();

  const espera = beto.app.aguardarConexao();
  await new Promise(setImmediate);
  const nova = await ana.app.conectar('BETO');

  expect(nova.estaAberta()).toBe(true);
  expect((await espera)?.estaAberta()).toBe(true);
});

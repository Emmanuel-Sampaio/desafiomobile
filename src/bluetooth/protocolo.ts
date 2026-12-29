// Formato das mensagens trocadas entre os celulares: um JSON por linha.

export type PacoteChat = {
  type: 'text' | 'image' | 'audio';
  // Texto da mensagem ou, em foto e áudio, o conteúdo do arquivo em base64.
  content: string;
  timestamp: number;
};

// "hello" é o aperto de mão: prova que do outro lado está este mesmo app.
export type Pacote = {type: 'hello'} | PacoteChat;

// A biblioteca só entrega uma mensagem ao encontrar este delimitador.
const DELIMITADOR = '\n';

// A biblioteca lê os bytes como ASCII e em pedaços. Acentos e emojis viajam
// como \uXXXX, que o JSON.parse desfaz, e assim nunca chegam corrompidos.
const escaparNaoAscii = (texto: string) =>
  texto.replace(
    /[\u007f-\uffff]/g,
    c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'),
  );

export const codificar = (pacote: Pacote): string =>
  escaparNaoAscii(JSON.stringify(pacote)) + DELIMITADOR;

// Devolve null quando a linha não é uma mensagem válida deste app.
export const decodificar = (linha: string): Pacote | null => {
  let dados: any;
  try {
    dados = JSON.parse(linha);
  } catch {
    return null;
  }

  if (dados?.type === 'hello') {
    return {type: 'hello'};
  }

  const tipoValido = ['text', 'image', 'audio'].includes(dados?.type);
  if (!tipoValido || typeof dados.content !== 'string') {
    return null;
  }

  return {
    type: dados.type,
    content: dados.content,
    timestamp:
      typeof dados.timestamp === 'number' ? dados.timestamp : Date.now(),
  };
};

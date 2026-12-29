import {codificar, decodificar} from '../src/bluetooth/protocolo';

const texto = (content: string) =>
  ({type: 'text', content, timestamp: 1} as const);

test('termina com o delimitador e não tem outra quebra de linha', () => {
  const linha = codificar(texto('linha 1\nlinha 2'));
  expect(linha.endsWith('\n')).toBe(true);
  expect(linha.indexOf('\n')).toBe(linha.length - 1);
});

test('acentos e emojis viajam em ASCII e voltam iguais', () => {
  const original = texto('não, coração! 👋');
  const linha = codificar(original);
  expect(linha).toMatch(/^[\x20-\x7e]+\n$/);
  expect(decodificar(linha.trimEnd())).toEqual(original);
});

test('ignora o que não é mensagem do app', () => {
  expect(decodificar('AT+CGMI')).toBeNull();
  expect(decodificar('null')).toBeNull();
  expect(decodificar('{"type":"outro","content":"x"}')).toBeNull();
  expect(decodificar('{"type":"text"}')).toBeNull();
});

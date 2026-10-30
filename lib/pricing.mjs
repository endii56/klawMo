const PER_MILLION = 1_000_000;

// USD por millon de tokens (precios de la API de Anthropic, octubre de 2026). cacheWrite = 1,25x la
// entrada (cache de 5 min); cacheRead = 0,1x, salvo donde Anthropic da otro. "prices" en
// config.json se suma a estos y manda si coincide el modelo.
const price = (input, output, cacheRead = input * 0.1) => ({ input, output, cacheWrite: input * 1.25, cacheRead });
export const DEFAULT_PRICES = {
  'claude-fable-5-1': price(10, 50, 0.25),
  'claude-fable-5': price(10, 50),
  'claude-opus-5-5': price(4, 20, 0.2),
  'claude-opus-5': price(5, 25),
  'claude-opus-4-8': price(5, 25),
  'claude-opus-4-7': price(5, 25),
  'claude-opus-4-6': price(5, 25),
  'claude-sonnet-5-5': price(2, 10),
  'claude-sonnet-5': price(2, 10),
  'claude-sonnet-4-6': price(3, 15),
  'claude-haiku-5-5': price(0.1, 0.5),
  'claude-haiku-4-5': price(1, 5),
  'claude-haiku-4-5-20251001': price(1, 5),
};

// Coste en USD para un unico mensaje de "usage", o null si el modelo no tiene precio.
export function costForUsage(model, usage, prices) {
  const rate = prices[model];
  if (!rate || !usage) return null;

  const input = usage.input_tokens || 0;
  const output = usage.output_tokens || 0;
  const cacheWrite = usage.cache_creation_input_tokens || 0;
  const cacheRead = usage.cache_read_input_tokens || 0;

  return (
    (input * rate.input) / PER_MILLION +
    (output * rate.output) / PER_MILLION +
    (cacheWrite * rate.cacheWrite) / PER_MILLION +
    (cacheRead * rate.cacheRead) / PER_MILLION
  );
}

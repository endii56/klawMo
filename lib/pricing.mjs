const PER_MILLION = 1_000_000;

// Coste en USD para un unico mensaje de "usage", o null si el modelo no tiene precio en config.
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

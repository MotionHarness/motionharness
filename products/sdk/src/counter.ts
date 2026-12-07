import type { ParameterEasing } from './authoring-types.js';
import { evaluateEasing } from './easing.js';

export interface CounterFormatOptions {
  decimals?: number;
  useGrouping?: boolean;
  prefix?: string;
  suffix?: string;
  groupSeparator?:string;
  decimalSeparator?:string;
  rounding?: 'half-away-from-zero' | 'floor' | 'ceil';
}
export interface CounterAnimationOptions {
  from: number; to: number; duration: number; start?: number; easing?: ParameterEasing;
}
export function counterValue(time: number, options: CounterAnimationOptions): number {
  const { from, to, duration, start = 0, easing = 'linear' } = options;
  if (![time, from, to, duration, start].every(Number.isFinite) || duration <= 0) throw new Error('Counter animation requires finite inputs and positive duration');
  if(time<start)return from;
  const progress = evaluateEasing(easing, Math.max(0, Math.min(1, (time - start) / duration)));
  const value = from * (1 - progress) + to * progress;
  if (!Number.isFinite(value)) throw new Error('Counter animation exceeds numerical range');
  return value;
}
export function formatCounter(value: number, options: CounterFormatOptions = {}): string {
  const { decimals = 0, useGrouping = true, prefix = '', suffix = '', groupSeparator=',',decimalSeparator='.',rounding = 'half-away-from-zero' } = options;
  if (!Number.isFinite(value) || !Number.isInteger(decimals) || decimals < 0 || decimals > 20 || typeof useGrouping !== 'boolean' || typeof prefix !== 'string' || typeof suffix !== 'string' || typeof groupSeparator!=='string' || typeof decimalSeparator!=='string' || !['half-away-from-zero','floor','ceil'].includes(rounding)) throw new Error('Invalid counter format input');
  const [mantissa, exponent = '0'] = Math.abs(value).toString().split('e');
  const [integer, fraction = ''] = mantissa.split('.');
  const digits = BigInt(integer + fraction), shift = Number(exponent) - fraction.length + decimals;
  let scaled: bigint;
  if (shift >= 0) scaled = digits * 10n ** BigInt(shift);
  else {
    const divisor = 10n ** BigInt(-shift), remainder = digits % divisor;
    scaled = digits / divisor;
    if (rounding === 'half-away-from-zero' ? remainder * 2n >= divisor : remainder !== 0n && (rounding === 'floor' ? value < 0 : value > 0)) scaled++;
  }
  const padded = scaled.toString().padStart(decimals + 1, '0');
  const whole = decimals ? padded.slice(0, -decimals) : padded;
  const grouped = useGrouping ? whole.replace(/\B(?=(\d{3})+(?!\d))/g, () => groupSeparator) : whole;
  return `${value < 0 && scaled !== 0n ? '-' : ''}${prefix}${grouped}${decimals ? decimalSeparator + padded.slice(-decimals) : ''}${suffix}`;
}

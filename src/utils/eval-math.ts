/**
 * Basic arithmetic for number fields: + − × ÷, parentheses and `%` ("50%" =
 * 0.5). Starting with × or ÷ works on the field's current value ("*2"); a
 * leading + or − is a sign, so negative values can still be typed.
 *
 * Hand-rolled recursive descent — never eval()/Function() (CSP-safe).
 * Returns null on anything malformed.
 */
export function evalMath(input: string, current?: number): number | null {
  const typed = input.replace(/×/g, '*').replace(/÷/g, '/').replace(/−/g, '-').trim()
  const s = current !== undefined && /^[*/]/.test(typed) ? `(${current.toFixed(10)})${typed}` : typed
  let i = 0
  const skip = () => {
    while (s[i] === ' ') i++
  }
  const factor = (): number => {
    skip()
    if (s[i] === '-') {
      i++
      return -factor()
    }
    if (s[i] === '+') {
      i++
      return factor()
    }
    let v: number
    if (s[i] === '(') {
      i++
      v = expr()
      skip()
      if (s[i++] !== ')') return NaN
    } else {
      let num = ''
      while (i < s.length && /[\d.]/.test(s[i])) num += s[i++]
      v = num === '' ? NaN : Number(num)
    }
    skip()
    if (s[i] === '%') {
      i++
      return v / 100
    }
    return v
  }
  const term = (): number => {
    let v = factor()
    skip()
    while (s[i] === '*' || s[i] === '/') {
      const op = s[i++]
      const r = factor()
      v = op === '*' ? v * r : v / r
      skip()
    }
    return v
  }
  function expr(): number {
    let v = term()
    skip()
    while (s[i] === '+' || s[i] === '-') {
      const op = s[i++]
      const r = term()
      v = op === '+' ? v + r : v - r
      skip()
    }
    return v
  }
  const result = expr()
  skip()
  return i === s.length && Number.isFinite(result) ? result : null
}

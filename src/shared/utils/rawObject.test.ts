import { describe, it, expect } from 'vitest';
import { asObject, ownValue, parseJsonObject } from './rawObject.js';

describe('parseJsonObject', () => {
  it('parses a JSON object string', () => {
    expect(parseJsonObject('{"a":1,"b":"x"}')).toEqual({ a: 1, b: 'x' });
  });

  it('non-string, unparsable, non-object and array input -> null', () => {
    for (const v of [null, undefined, 42, { a: 1 }, '', '{bad', '42', '"str"', 'null', 'true', '[1,2]', '[]']) {
      expect(parseJsonObject(v)).toBeNull();
    }
  });
});

describe('asObject', () => {
  it('accepts a plain object or a JSON object string', () => {
    const o = { a: 1 };
    expect(asObject(o)).toBe(o);
    expect(asObject('{"a":1}')).toEqual({ a: 1 });
  });

  it('null, arrays, primitives and bad JSON -> null', () => {
    for (const v of [null, undefined, [], [1], 1, true, '{bad', '[1]', '"x"']) {
      expect(asObject(v)).toBeNull();
    }
  });
});

describe('ownValue', () => {
  it('reads own keys only', () => {
    expect(ownValue({ a: 1 }, 'a')).toBe(1);
    expect(ownValue({ a: 1 }, 'b')).toBeUndefined();
    expect(ownValue(Object.create({ a: 1 }) as object, 'a')).toBeUndefined();
    expect(ownValue({}, 'toString')).toBeUndefined();
    expect(ownValue(null, 'a')).toBeUndefined();
  });

  it('a JSON "__proto__" key is an own key, never the prototype', () => {
    const o = parseJsonObject('{"__proto__":{"x":1}}');
    expect(ownValue(o, 'x')).toBeUndefined();
    expect(ownValue(o, '__proto__')).toEqual({ x: 1 });
  });
});

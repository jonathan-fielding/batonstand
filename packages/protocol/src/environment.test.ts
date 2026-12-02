import { describe, expect, it } from 'vitest'
import {
  parseEnvironmentVariables,
  problemWithVariableName,
  problemWithVariableValue,
} from './environment.ts'

describe('variable names', () => {
  it.each(['PATH', 'my_var', '_x', 'A1'])('allows %s', (name) => {
    expect(problemWithVariableName(name)).toBeUndefined()
  })

  it.each(['', '1ABC', 'has space', 'a-b', 'a=b', 'BATONSTAND_PORT'])('rejects %j', (name) => {
    expect(problemWithVariableName(name)).toBeTypeOf('string')
  })
})

describe('variable values', () => {
  it('allows an empty value, and rejects a null character or a huge one', () => {
    expect(problemWithVariableValue('')).toBeUndefined()
    expect(problemWithVariableValue('a\0b')).toBeTypeOf('string')
    expect(problemWithVariableValue('x'.repeat(40_000))).toBeTypeOf('string')
  })
})

describe('parseEnvironmentVariables', () => {
  it('keeps what can be used and drops the rest', () => {
    expect(parseEnvironmentVariables({ OK: '1', 'no good': 'x', BATONSTAND_X: 'y' })).toEqual({
      OK: '1',
    })
    expect(parseEnvironmentVariables({ N: 1, S: '2' })).toEqual({ S: '2' })
    expect(parseEnvironmentVariables(null)).toEqual({})
    expect(parseEnvironmentVariables(['a'])).toEqual({})
  })
})

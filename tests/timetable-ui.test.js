const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')

test('课表建议基于草稿而不修改已保存课表', () => {
  const os = require('node:os')
  const path = require('node:path')
  const { initTimetable, suggestFromObservations, getTimetable } = require('../build/providers/timetable')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-suggest-'))
  try {
    initTimetable(dir)
    const monday = new Date()
    monday.setDate(monday.getDate() + ((1 - monday.getDay() + 7) % 7))
    monday.setHours(8, 0, 0, 0)
    const draft = { 1: ['manual', null] }
    const result = suggestFromObservations({ suggestion: [monday.getTime()] }, id => id, draft)
    assert.equal(result.table['1'][0], 'manual')
    assert.equal(result.filled, 0)
    assert.equal(getTimetable()['1'][0], null)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

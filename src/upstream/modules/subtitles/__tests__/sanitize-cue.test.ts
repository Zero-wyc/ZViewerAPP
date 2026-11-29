import assert from 'node:assert/strict'
import test from 'node:test'
import { sanitizeCueHtml } from '../sanitize-cue.ts'

test('keeps the formatting tags the subtitle parser emits', () => {
  assert.equal(sanitizeCueHtml('<b>粗体</b><i>斜体</i><u>u</u><s>s</s><br/>下一行'), '<b>粗体</b><i>斜体</i><u>u</u><s>s</s><br>下一行')
  assert.equal(sanitizeCueHtml('<span style="color:#FFCC00">黄色</span>'), '<span style="color:#FFCC00">黄色</span>')
  assert.equal(sanitizeCueHtml('<font color="red">红</font>'), '<span style="color:red">红</span>')
})

test('drops script-capable markup and attributes', () => {
  assert.equal(sanitizeCueHtml('<img src=x onerror="alert(1)">字幕'), '字幕')
  assert.equal(sanitizeCueHtml('<script>alert(1)</script>'), 'alert(1)')
  assert.equal(sanitizeCueHtml('<span style="color:red" onclick="x()">a</span>'), 'a</span>')
  assert.equal(sanitizeCueHtml('<span style="color:red;background:url(javascript:x)">a</span>'), 'a</span>')
  assert.equal(sanitizeCueHtml('<a href="javascript:alert(1)">链接</a>'), '链接')
  assert.equal(sanitizeCueHtml('<svg onload=alert(1)>'), '')
})

test('escapes stray markup characters but keeps valid entities', () => {
  assert.equal(sanitizeCueHtml('a < b'), 'a &lt; b')
  assert.equal(sanitizeCueHtml('5 > 3 & "x"'), '5 &gt; 3 &amp; &quot;x&quot;')
  assert.equal(sanitizeCueHtml('&lt;script&gt; &amp; &#39; &#x27;'), '&lt;script&gt; &amp; &#39; &#x27;')
})

test('keeps comparison text intact instead of treating it as a tag', () => {
  assert.equal(sanitizeCueHtml('1 < 2, 3 > 2'), '1 &lt; 2, 3 &gt; 2')
  assert.equal(sanitizeCueHtml('<3 和 <b>粗</b>'), '&lt;3 和 <b>粗</b>')
})

test('non-string cue text renders as empty instead of throwing', () => {
  assert.equal(sanitizeCueHtml(undefined), '')
  assert.equal(sanitizeCueHtml(null), '')
  assert.equal(sanitizeCueHtml(42), '')
})

test('many unclosed tag starts are sanitized in linear time', () => {
  const input = '<a'.repeat(200_000)
  const started = performance.now()
  const output = sanitizeCueHtml(input)
  assert.ok(performance.now() - started < 1000)
  assert.equal(output, '&lt;a'.repeat(200_000))
})


import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

const { youtubeVideo } = runInNewContext(readFileSync('public/youtube.js', 'utf8') + ';({youtubeVideo})', {
  URL,
  setInterval: () => {},
})
test('YouTube URLs resolve to one public watch URL without tracking parameters', () => {
  const id = 'M7lc1UVf-VE'
  for (const link of [
    'www.youtube.com/watch?v=' + id + '&list=abc',
    'youtu.be/' + id + '?si=xyz',
    'm.youtube.com/shorts/' + id,
    'www.youtube-nocookie.com/embed/' + id,
    'youtube.com/live/' + id,
    'music.youtube.com/watch?v=' + id,
  ])
    assert.equal(youtubeVideo('https://' + link).url, 'https://www.youtube.com/watch?v=' + id)
  assert.equal(youtubeVideo('https://youtu.be/' + id + '?t=1m2s').start, 62)
})
test('unrelated domains and malformed IDs cannot supply embed markup', () => {
  for (const url of [
    'https://notyoutube.com/watch?v=M7lc1UVf-VE',
    'https://youtube.com.example.org/watch?v=M7lc1UVf-VE',
    'https://youtu.be/%3Cscript%3E',
    'https://youtube.com/watch',
    '/sample.mp4',
  ])
    assert.equal(youtubeVideo(url), null)
})

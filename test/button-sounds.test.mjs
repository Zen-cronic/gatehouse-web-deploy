import assert from 'node:assert/strict';
import test from 'node:test';
import {installButtonSounds} from '../public/button-sounds.js';

function fixture() {
  let click;
  const sounds = [];
  const doc = {addEventListener(key, listener) {
    assert.equal(key, 'click');
    click = listener;
  }};
  const win = {Audio: class {
    constructor(url) { this.url = url; }
    async play() { sounds.push(this.url); }
    pause() {}
  }};
  installButtonSounds(doc, win);
  return {click, sounds};
}

function gesture(selector = 'button', {disabled = false, ...options} = {}) {
  const control = {matches: () => disabled};
  const target = {closest: list => list.split(', ').includes(selector) ? control : null};
  return {target, isTrusted: true, button: 0, detail: 1, ...options};
}

test('ordinary links, buttons, form actions and keyboard activation each trigger one local take', () => {
  const {click, sounds} = fixture();
  for (const selector of ['button','a[href]','input[type="submit"]','[role="button"]']) click(gesture(selector));
  click(gesture('button', {detail: 0}));
  assert.equal(sounds.length, 5);
  for (const [index, url] of sounds.entries()) {
    assert.match(url, /^\/button-sounds\/hi75-soft-[1-7]\.mp3$/);
    assert.notEqual(url, sounds[index - 1]);
  }
});

test('plain content, disabled controls, modified and synthetic actions stay silent', () => {
  const {click, sounds} = fixture();
  click(gesture('div'));
  for (const options of [{disabled: true}, {metaKey: true}, {button: 2}, {isTrusted: false}]) click(gesture('button', options));
  assert.equal(sounds.length, 0);
});

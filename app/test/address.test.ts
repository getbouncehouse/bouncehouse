import { describe, expect, it } from 'vitest';
import { displayAddress, isStartPage } from '../src/address';

describe('the start page', () => {
  it('is recognized on every platform origin and in dev', () => {
    expect(isStartPage('tauri://localhost/padtest.html')).toBe(true);
    expect(isStartPage('http://tauri.localhost/padtest.html')).toBe(true);
    expect(isStartPage('http://localhost:5173/padtest.html')).toBe(true);
  });
  it('is not a page of the same name elsewhere', () => {
    expect(isStartPage('https://example.com/padtest.html')).toBe(false);
    expect(isStartPage('tauri://localhost/index.html')).toBe(false);
    expect(isStartPage('not a url')).toBe(false);
  });
  it('shows as an empty address bar', () => {
    expect(displayAddress('tauri://localhost/padtest.html')).toBe('');
    expect(displayAddress('https://poki.com/')).toBe('https://poki.com/');
    expect(displayAddress('tauri://localhost/blocked.html?why=filter&to=https%3A%2F%2Fbad.example%2Fx')).toBe('https://bad.example/x');
    expect(displayAddress('https://evil.example/blocked.html?to=https%3A%2F%2Fpoki.com%2F')).toBe('https://evil.example/blocked.html?to=https%3A%2F%2Fpoki.com%2F');
  });
});

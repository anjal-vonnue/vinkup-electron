import { describe, expect, it } from 'vitest';
import { uniqueImportPath } from './uniqueImportPath';

describe('uniqueImportPath', () => {
  it('adds the label before the extension, then increments on subsequent collisions', () => {
    const taken = new Set(['styles.css']);
    const first = uniqueImportPath('styles.css', 'html_day1_task2', taken);
    expect(first).toBe('styles_html_day1_task2.css');

    taken.add(first);
    expect(uniqueImportPath('styles.css', 'html_day1_task2', taken)).toBe(
      'styles_html_day1_task2_2.css'
    );
  });

  it('keeps file names without extensions and leading-dot files intact', () => {
    expect(uniqueImportPath('src/app.js', 'day1_html', new Set(['src/app.js']))).toBe(
      'src/app_day1_html.js'
    );
    expect(uniqueImportPath('.env', 'day1_html', new Set(['.env']))).toBe('.env_day1_html');
  });
});

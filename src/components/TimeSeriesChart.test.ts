import { describe, expect, it } from 'vitest';
import { drawable, withAlpha, xRange, timeTick } from './TimeSeriesChart';

describe('xRange', () => {
  it('shows the last minute before there are two samples', () => {
    expect(xRange(null, null, 1000)).toEqual([940, 1000]);
    expect(xRange(500, 500)).toEqual([440, 500]);
  });

  it('fits the samples once they span time, up to now', () => {
    expect(xRange(500, 503, 503)).toEqual([500, 503]);
    expect(xRange(500, 503, 510)).toEqual([500, 510]);
  });

  it('looks back at most ten minutes, so samples from before a pause do not squeeze the chart', () => {
    // Back after 20 minutes in the background: samples from 0 to 600, then from 1800 on.
    expect(xRange(0, 1806, 1806)).toEqual([1206, 1806]);
  });
});

describe('drawable', () => {
  it('draws nothing until there are two samples', () => {
    expect(drawable([[100], [5], [6]])).toEqual([[], [], []]);
    const two: [number[], number[], number[]] = [[100, 103], [5, 6], [1, 2]];
    expect(drawable(two)).toBe(two);
  });
});

describe('timeTick', () => {
  const at = (h: number, m: number, s: number) => new Date(2026, 11, 13, h, m, s).getTime() / 1000;
  it('labels minutes with the time and seconds between them, never the date', () => {
    expect(timeTick(at(8, 30, 45), 15)).toBe(':45');
    expect(timeTick(at(8, 31, 0), 15)).toBe('8:31am');
    expect(timeTick(at(0, 5, 0), 300)).toBe('12:05am');
    expect(timeTick(at(13, 0, 30), 300)).toBe('1:00pm');
  });
});


describe('withAlpha', () => {
  it('handles the minified #000 from light themes without painting an opaque fill', () => {
    expect(withAlpha('#000', 0.22)).toBe('rgba(0, 0, 0, 0.22)');
    expect(withAlpha('#000000', 0)).toBe('rgba(0, 0, 0, 0)');
    expect(withAlpha('#3ccf7a', 0.22)).toBe('rgba(60, 207, 122, 0.22)');
    expect(withAlpha('rgb(76, 141, 255)', 0.5)).toBe('rgba(76, 141, 255, 0.5)');
    expect(withAlpha('currentColor', 0.5)).toBeNull();
  });
});

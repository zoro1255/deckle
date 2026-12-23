import { describe, expect, it } from 'vitest';
import { parseComicInfoXml } from '../core/comicInfo';
import { parseSeriesFromMetadataOrFilename } from '../core/seriesParser';

describe('parseComicInfoXml', () => {
  it('parses standard ComicInfo fields including entities and Manga flag', () => {
    const xml = `<?xml version="1.0"?>
      <ComicInfo>
        <Title>Lantern &amp; Rain</Title>
        <Series>Quiet Streets</Series>
        <Number>04</Number>
        <Volume>2</Volume>
        <Writer>A. Writer</Writer>
        <Year>2025</Year>
        <PageCount>188</PageCount>
        <Manga>YesAndRightToLeft</Manga>
      </ComicInfo>`;
    const parsed = parseComicInfoXml(xml);
    expect(parsed).toEqual({
      title: 'Lantern & Rain',
      series: 'Quiet Streets',
      number: '04',
      volume: '2',
      writer: 'A. Writer',
      year: 2025,
      pageCount: 188,
      manga: 'YesAndRightToLeft',
    });
  });

  it('returns undefined for unrelated XML', () => {
    expect(parseComicInfoXml('<root><foo>bar</foo></root>')).toBeUndefined();
  });
});

describe('parseSeriesFromMetadataOrFilename', () => {
  it('prefers ComicInfo.xml over filename', () => {
    const info = parseSeriesFromMetadataOrFilename('weird_scan_001.cbz', {
      series: 'Actual Series',
      number: '7',
      title: 'Real Title',
    });
    expect(info.series).toBe('Actual Series');
    expect(info.number).toBe('7');
    expect(info.title).toBe('Real Title');
  });

  it('parses common issue/volume/year patterns from filenames', () => {
    expect(parseSeriesFromMetadataOrFilename('Harbor Watch #012 (2024) [Digital].cbz')).toMatchObject({
      series: 'Harbor Watch',
      number: '12',
      year: 2024,
    });
    expect(parseSeriesFromMetadataOrFilename('Night_Bus_Vol.02_Ch.15.cbr')).toMatchObject({
      series: 'Night Bus',
      volume: '02',
      number: '15',
    });
    expect(parseSeriesFromMetadataOrFilename('Skytrain Echoes 003.cbz')).toMatchObject({
      series: 'Skytrain Echoes',
      number: '3',
    });
  });
});

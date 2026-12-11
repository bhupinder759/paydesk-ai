import { Injectable } from '@nestjs/common';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface PolicyChunk {
  id: string; // e.g. REF-2, used as the citation
  title: string;
  text: string;
  source: string;
}

const STOP = new Set('a an the of to and or for in on is are be we our you your it its if by with at as this that from can any'.split(' '));

function tokens(s: string): string[] {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length > 1 && !STOP.has(t));
}

/**
 * Retrieval over the policy docs with BM25 ranking. Small and dependency-free on purpose:
 * the docs are tiny, and exact policy ids make citations easy to check in evals.
 */
@Injectable()
export class PolicyService {
  private chunks: PolicyChunk[] = [];
  private tf: Map<string, number>[] = [];
  private df = new Map<string, number>();
  private avgLen = 0;

  constructor(dir: string = join(__dirname, 'docs')) {
    for (const file of readdirSync(dir).filter((f) => f.endsWith('.md'))) {
      const md = readFileSync(join(dir, file), 'utf8');
      for (const part of md.split(/^## /m).slice(1)) {
        const [head, ...rest] = part.split('\n');
        const m = head.match(/^([A-Z]+-\d+)\s+(.*)$/);
        if (!m) continue;
        this.chunks.push({ id: m[1], title: m[2].trim(), text: rest.join(' ').trim(), source: file });
      }
    }
    let total = 0;
    for (const c of this.chunks) {
      const toks = tokens(`${c.title} ${c.title} ${c.text}`);
      total += toks.length;
      const m = new Map<string, number>();
      for (const t of toks) m.set(t, (m.get(t) ?? 0) + 1);
      this.tf.push(m);
      for (const t of m.keys()) this.df.set(t, (this.df.get(t) ?? 0) + 1);
    }
    this.avgLen = total / Math.max(1, this.chunks.length);
  }

  search(query: string, k = 3): PolicyChunk[] {
    const q = tokens(query);
    const N = this.chunks.length;
    const k1 = 1.2;
    const b = 0.75;
    const scored = this.chunks.map((c, i) => {
      const tf = this.tf[i];
      const len = [...tf.values()].reduce((a, v) => a + v, 0);
      let score = 0;
      for (const t of q) {
        const f = tf.get(t);
        if (!f) continue;
        const df = this.df.get(t) ?? 0;
        const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
        score += (idf * f * (k1 + 1)) / (f + k1 * (1 - b + (b * len) / this.avgLen));
      }
      return { c, score };
    });
    return scored
      .filter((s) => s.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, k)
      .map((s) => s.c);
  }

  get(id: string): PolicyChunk | undefined {
    return this.chunks.find((c) => c.id === id);
  }

  all(): PolicyChunk[] {
    return [...this.chunks];
  }
}

#!/usr/bin/env node
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parseArgs, fail, printJson } from './lib/cli.mjs';
const HELP_TEXT = '用法: node topic-radar --input <csv> [--json] [--out <md>]';
function gradeCn(g) { return g === 'green' ? '绿' : g === 'yellow' ? '黄' : g === 'unknown' ? '未知' : '红'; }
function parseCsvText(text) {
  const lines = String(text == null ? '' : text).replace(/^\uFEFF/, '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return [];
  const header = lines[0].split(',').map((h) => h.trim());
  return lines.slice(1).map((line) => {
    const cells = line.split(',').map((c) => c.trim());
    const row = {};
    header.forEach((h, i) => { row[h] = cells[i] === undefined ? '' : cells[i]; });
    return row;
  });
}
function pick(row, names) {
  for (const name of names) {
    if (row[name] !== undefined && String(row[name]).trim() !== '') return String(row[name]).trim();
  }
  return '';
}
function toNum(v, field) {
  const n = Number(String(v == null ? '' : v).trim());
  if (!Number.isFinite(n)) throw new Error('字段「' + field + '」不是数字：' + v);
  return n;
}
function pct(x) { return Math.round(x * 1000) / 10; }
function rateOf(num, den) { return den > 0 ? num / den : null; }
function levelOf(x, hi, lo) { if (x === null) return 'unknown'; return x >= hi ? 'green' : x >= lo ? 'yellow' : 'red'; }
function worst(levels) {
  if (levels.indexOf('red') >= 0) return 'red';
  if (levels.indexOf('yellow') >= 0) return 'yellow';
  if (levels.indexOf('unknown') >= 0) return 'unknown';
  return 'green';
}
function parseRows(raw) {
  if (!Array.isArray(raw)) throw new Error('输入必须是行数组');
  const rows = raw.map(normalizeRow);
  if (!rows.length) throw new Error('清单为空，请提供至少一行数据');
  return rows;
}
function parseCsv(text) { return parseRows(parseCsvText(text)); }const NAME_ALIASES = ["pillar","支柱","选题支柱"];
const WEIGHT_ALIASES = ["weight","条数","数量","占比"];
const TARGETS = [["干货教程",50],["热点话题",30],["产品种草",20]];
function normalizeRow(row) {
  const name = pick(row, NAME_ALIASES);
  const wRaw = pick(row, WEIGHT_ALIASES);
  if (name === '') throw new Error('缺少名称列（pillar）');
  if (wRaw === '') throw new Error('缺少权重列（weight）');
  const w = toNum(wRaw, 'weight');
  if (w < 0) throw new Error('权重不能为负');
  return { name, w };
}
function parseTopicRadarJson(text) { return parseRows(JSON.parse(text)); }
function analyze(rows) {
  const total = rows.reduce((a, r) => a + r.w, 0);
  if (total <= 0) throw new Error('权重合计必须大于 0');
  const acc = new Map();
  TARGETS.forEach((t) => acc.set(t[0], 0));
  let otherW = 0;
  rows.forEach((r) => {
    if (acc.has(r.name)) acc.set(r.name, acc.get(r.name) + r.w);
    else otherW += r.w;
  });
  const details = TARGETS.map((t) => {
    const actual = pct(acc.get(t[0]) / total);
    const dev = Math.round((actual - t[1]) * 10) / 10;
    const level = Math.abs(dev) <= 10 ? 'green' : Math.abs(dev) <= 20 ? 'yellow' : 'red';
    return { pillar: t[0], target_pct: t[1], actual_pct: actual, dev_pp: dev, level };
  });
  const other = { pillar: '其他', target_pct: null, actual_pct: pct(otherW / total), dev_pp: null, level: null };
  const maxDev = details.reduce((m, d) => Math.max(m, Math.abs(d.dev_pp)), 0);
  const grade = maxDev <= 10 ? 'green' : maxDev <= 20 ? 'yellow' : 'red';
  const actions = [];
  details.forEach((d) => {
    if (d.actual_pct === 0) actions.push('【' + d.pillar + '】目标 ' + d.target_pct + '%，当前完全缺失：先排 1-2 条铺底内容');
    else if (Math.abs(d.dev_pp) > 10) actions.push('【' + d.pillar + '】目标 ' + d.target_pct + '%，实际 ' + d.actual_pct + '%（偏差 ' + d.dev_pp + ' pp）：' + (d.dev_pp > 0 ? '削减该支柱占比' : '补齐该支柱选题'));
  });
  if (!actions.length) actions.push('结构健康：各支柱均在目标 ±10 pp 内，按当前配比继续排期');
  return { total: rows.length, weight_sum: total, max_dev_pp: maxDev, grade, actions, details, other };
}
function toMarkdown(r) {
  const lines = [];
  lines.push('# 小红书爆款选题雷达结构诊断');
  lines.push('');
  lines.push('- 覆盖 ' + r.total + ' 行，权重合计 ' + r.weight_sum + '（分级：' + gradeCn(r.grade) + '，最大偏差 ' + r.max_dev_pp + ' pp）');
  lines.push('- 其他类占比：' + r.other.actual_pct + '%');
  lines.push('');
  lines.push('## 支柱配比');
  r.details.forEach((d) => lines.push('- 「' + d.pillar + '」目标 ' + d.target_pct + '%，实际 ' + d.actual_pct + '%（偏差 ' + d.dev_pp + ' pp，' + gradeCn(d.level) + '）'));
  lines.push('');
  lines.push('## 调整动作');
  r.actions.forEach((a) => lines.push('- ' + a));
  lines.push('');
  lines.push('> 阈值为启发式自查口径，不是小红书官方标准；目标配比为启发式口径，可按类目调整。');
  return lines.join('\n');
}

function main() {
  const { flags } = parseArgs(process.argv.slice(2), { booleans: ['json', 'help'] });
  if (flags.help) { process.stdout.write(HELP_TEXT); return; }
  if (!flags.input) fail('缺少 --input 参数（CSV 文件路径）');
  let rows;
  try { rows = parseCsv(fs.readFileSync(flags.input, 'utf8')); } catch (error) { fail('读取或解析输入失败：' + error.message); }
  const result = analyze(rows);
  if (flags.json) { printJson(Object.assign({ ok: true, input: flags.input }, result)); return; }
  const md = toMarkdown(result);
  if (flags.out) { fs.writeFileSync(flags.out, md, 'utf8'); printJson({ ok: true, out: flags.out, grade: result.grade }); return; }
  process.stdout.write(md + '\n');
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();

export { parseTopicRadarJson, analyze as analyzeTopicRadar };

import { randomUUID } from 'node:crypto';
import { isGradeCode, isKanaDirection, normalizeKana, type DrawnQuestion, type GradeResult, type PracticeRecord, type QuestionDirection, type VocabularyEntry } from './domain';

export type WeightDirection = 'zh-to-ja' | 'ja-to-zh';
export type WordWeights = Record<WeightDirection, number>;

export const INITIAL_WEIGHT = 1;
export const MIN_WEIGHT = 0.2;
export const MAX_WEIGHT = 8;
const WRONG_FACTOR = 1.6;
const CORRECT_FACTOR = 0.7;

interface WordText {
	japanese: string;
	kana: string;
	chinese: string;
}

/** A word tracked by a stable id. Workbook row numbers are never used as identity. */
export interface TrackedWord extends WordText {
	id: string;
	aliases: WordText[];
	active: boolean;
	position: number;
	weights: WordWeights;
}

export interface WeightStore {
	version: 1;
	words: TrackedWord[];
	appliedQuestionIds: string[];
}

export function weightDirection(direction: QuestionDirection): WeightDirection {
	return isKanaDirection(direction) ? 'ja-to-zh' : 'zh-to-ja';
}

export function nextWeight(weight: number, result: GradeResult['result']): number {
	const factor = result === 0 ? WRONG_FACTOR : result === 1 ? CORRECT_FACTOR : 1;
	return Math.min(MAX_WEIGHT, Math.max(MIN_WEIGHT, weight * factor));
}

function textOf({ japanese, kana, chinese }: WordText): WordText {
	return { japanese, kana, chinese };
}

function compact(value: string): string {
	return value.normalize('NFKC').toLowerCase().replace(/\s+/g, '');
}

function stripPunctuation(value: string): string {
	return compact(value).replace(/[\p{P}\p{S}]+/gu, '') || compact(value);
}

function exactKey(word: WordText): string {
	return JSON.stringify([compact(word.japanese), normalizeKana(word.kana), stripPunctuation(word.chinese)]);
}

interface Features {
	japanese: string;
	kana: string;
	chinese: string;
	meanings: string[];
}

function features(word: WordText): Features {
	const withoutTags = word.chinese.normalize('NFKC').replace(/\[[^\]]*\]|【[^】]*】/g, '');
	const source = stripPunctuation(withoutTags) ? withoutTags : word.chinese;
	return {
		japanese: normalizeKana(compact(word.japanese)),
		kana: normalizeKana(word.kana),
		chinese: stripPunctuation(source),
		meanings: source.split(/[;；、,，/／|｜]+/).map(stripPunctuation).filter(Boolean),
	};
}

function editSimilarity(left: string, right: string): number {
	if (left === right) {
		return 1;
	}
	const a = Array.from(left);
	const b = Array.from(right);
	const longest = Math.max(a.length, b.length);
	if (Math.abs(a.length - b.length) / longest > 0.6) {
		return 0;
	}
	let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
	for (let i = 1; i <= a.length; i++) {
		const current = [i];
		for (let j = 1; j <= b.length; j++) {
			current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
		}
		previous = current;
	}
	return 1 - previous[b.length] / longest;
}

function meaningSimilarity(left: Features, right: Features): number {
	if (left.chinese === right.chinese) {
		return 1;
	}
	if (left.meanings.some((meaning) => right.meanings.includes(meaning))) {
		return 0.8;
	}
	const [shorter, longer] = left.chinese.length <= right.chinese.length ? [left.chinese, right.chinese] : [right.chinese, left.chinese];
	const base = editSimilarity(left.chinese, right.chinese);
	return shorter.length >= 2 && longer.includes(shorter) ? Math.max(base, 0.7) : base;
}

/**
 * Scores how likely two different rows are the same word before and after an edit.
 * Returns 0 when the evidence is too weak. `strict` is used when the target already
 * has its own history, so unrelated senses of one spelling are kept apart.
 */
function editScore(left: Features, right: Features, strict = false): number {
	const sameJapanese = left.japanese === right.japanese;
	const sameKana = left.kana === right.kana;
	const sameChinese = left.chinese === right.chinese;
	const sameCount = Number(sameJapanese) + Number(sameKana) + Number(sameChinese);

	const kana = editSimilarity(left.kana, right.kana);
	const japanese = editSimilarity(left.japanese, right.japanese);
	if (sameCount === 0 && kana < 0.6 && japanese < 0.6) {
		return 0;
	}
	const chinese = meaningSimilarity(left, right);
	const score = sameCount + (japanese + kana + chinese) / 3;
	const kanaLength = Math.max(left.kana.length, right.kana.length);
	// Synonyms often share a stem, so only small corrections of the reading count.
	const correctedKana = kana >= 0.7 || (kanaLength >= 3 && (1 - kana) * kanaLength < 1.01);

	if (sameCount >= 2) {
		return strict && !sameChinese && chinese < 0.5 ? 0 : score;
	}
	if (sameJapanese) {
		return (strict ? kana >= 0.6 && chinese >= 0.5 : kana >= 0.5 || chinese >= 0.5) ? score : 0;
	}
	if (sameKana) {
		// A shared reading alone is common among homophones, so the meaning has to agree too.
		return chinese >= (strict ? 0.6 : 0.5) ? score : 0;
	}
	if (sameChinese) {
		return correctedKana ? score : 0;
	}
	return !strict && correctedKana && kana >= 0.7 && chinese >= 0.7 && japanese >= 0.6 ? score : 0;
}

function createWord(word: WordText, position: number, active: boolean): TrackedWord {
	return {
		id: randomUUID(),
		...textOf(word),
		aliases: [],
		active,
		position,
		weights: { 'zh-to-ja': INITIAL_WEIGHT, 'ja-to-zh': INITIAL_WEIGHT },
	};
}

function renameWord(word: TrackedWord, next: WordText): void {
	const nextKey = exactKey(next);
	const aliases = [textOf(word), ...word.aliases].filter((alias) => exactKey(alias) !== nextKey);
	Object.assign(word, textOf(next), { aliases: aliases.slice(0, 20) });
}

function distinctEntries(entries: VocabularyEntry[]): Map<string, { entry: VocabularyEntry; position: number }> {
	const distinct = new Map<string, { entry: VocabularyEntry; position: number }>();
	entries.forEach((entry, position) => {
		const key = exactKey(entry);
		if (!distinct.has(key)) {
			distinct.set(key, { entry, position });
		}
	});
	return distinct;
}

function isUsableRecord(record: PracticeRecord): boolean {
	const word = record?.vocabulary;
	return Boolean(record?.questionId) && isGradeCode(record.result) && Boolean(word)
		&& typeof word.japanese === 'string' && typeof word.kana === 'string' && typeof word.chinese === 'string';
}

/** Builds the first store from history recorded before stable ids existed. */
function migrateHistory(entries: VocabularyEntry[], records: PracticeRecord[]): WeightStore {
	interface Seen { text: WordText; first: number; last: number; position: number }
	const seen = new Map<string, Seen>();
	records.forEach((record, index) => {
		const key = exactKey(record.vocabulary);
		const known = seen.get(key);
		if (known) {
			known.last = index;
		} else {
			const row = Number(/^row-(\d+)$/.exec(record.vocabulary.id ?? '')?.[1]);
			seen.set(key, { text: textOf(record.vocabulary), first: index, last: index, position: Number.isFinite(row) ? row - 2 : -1 });
		}
	});

	const current = distinctEntries(entries);
	const candidates = [...current].map(([key, { entry, position }]) => ({
		word: createWord(entry, position, true),
		variants: [features(entry)],
		first: seen.get(key)?.first ?? Infinity,
	}));
	const orphans: TrackedWord[] = [];

	const stale = [...seen].filter(([key]) => !current.has(key)).map(([, value]) => value).sort((a, b) => b.last - a.last);
	for (const old of stale) {
		const oldFeatures = features(old.text);
		let best: (typeof candidates)[number] | undefined;
		let bestScore = 0;
		for (const candidate of candidates) {
			if (candidate.first <= old.last) {
				continue;
			}
			const strict = candidate.first !== Infinity;
			let score = Math.max(...candidate.variants.map((variant) => editScore(oldFeatures, variant, strict)));
			if (score > 0) {
				score += 0.01 / (1 + Math.abs(candidate.word.position - old.position));
				if (score > bestScore) {
					best = candidate;
					bestScore = score;
				}
			}
		}
		if (best) {
			best.word.aliases.push(old.text);
			best.variants.push(oldFeatures);
			best.first = old.first;
		} else {
			orphans.push(createWord(old.text, old.position, false));
		}
	}
	return { version: 1, words: [...candidates.map((candidate) => candidate.word), ...orphans], appliedQuestionIds: [] };
}

/** Maps the current workbook rows onto tracked words, following moves and edits. */
function reconcile(store: WeightStore, entries: VocabularyEntry[]): void {
	const current = distinctEntries(entries);
	const matched = new Map<string, TrackedWord>();

	// Prefer previously active words when an exact duplicate exists in the store.
	const ordered = [...store.words].sort((a, b) => Number(b.active) - Number(a.active));
	for (const word of ordered) {
		const key = exactKey(word);
		if (current.has(key) && !matched.has(key)) {
			matched.set(key, word);
		}
	}

	const taken = new Set(matched.values());
	const missing = store.words.filter((word) => word.active && !taken.has(word));
	const added = [...current].filter(([key]) => !matched.has(key)).map(([key, value]) => ({ key, ...value, features: features(value.entry) }));

	const pairs: Array<{ word: TrackedWord; key: string; score: number }> = [];
	for (const word of missing) {
		const wordFeatures = features(word);
		const aliasKeys = new Set(word.aliases.map(exactKey));
		for (const candidate of added) {
			const score = aliasKeys.has(candidate.key) ? 10 : editScore(wordFeatures, candidate.features);
			if (score > 0) {
				pairs.push({ word, key: candidate.key, score: score + 0.01 / (1 + Math.abs(word.position - candidate.position)) });
			}
		}
	}
	pairs.sort((a, b) => b.score - a.score);
	for (const { word, key } of pairs) {
		if (!taken.has(word) && !matched.has(key)) {
			matched.set(key, word);
			taken.add(word);
		}
	}

	// Removed words stay in the store so their weights return if the word is restored.
	for (const word of store.words) {
		word.active = false;
	}
	for (const [key, { entry, position }] of current) {
		let word = matched.get(key);
		if (!word) {
			word = createWord(entry, position, true);
			store.words.push(word);
		} else if (exactKey(word) !== key) {
			renameWord(word, entry);
		} else {
			Object.assign(word, textOf(entry));
		}
		word.active = true;
		word.position = position;
	}
}

function createLookup(store: WeightStore): (word: WordText, wordId?: string) => TrackedWord | undefined {
	const byId = new Map(store.words.map((word) => [word.id, word]));
	const byKey = new Map<string, TrackedWord>();
	const ordered = [...store.words].sort((a, b) => Number(a.active) - Number(b.active));
	for (const word of ordered) {
		for (const alias of word.aliases) {
			byKey.set(exactKey(alias), word);
		}
	}
	for (const word of ordered) {
		byKey.set(exactKey(word), word);
	}
	return (word, wordId) => (wordId ? byId.get(wordId) : undefined) ?? byKey.get(exactKey(word));
}

export function isWeightStore(value: unknown): value is WeightStore {
	const store = value as WeightStore | undefined;
	return Boolean(store) && store?.version === 1 && Array.isArray(store.words) && Array.isArray(store.appliedQuestionIds);
}

/** Reconciles tracked words with the workbook and applies any grades not yet counted. */
export function syncWeights(existing: WeightStore | undefined, entries: VocabularyEntry[], history: PracticeRecord[]): WeightStore {
	const records = history.filter(isUsableRecord);
	const store = existing ?? migrateHistory(entries, records);
	if (entries.length > 0) {
		reconcile(store, entries);
	}

	const applied = new Set(store.appliedQuestionIds);
	let lookup = createLookup(store);
	for (const record of records) {
		if (applied.has(record.questionId)) {
			continue;
		}
		let word = lookup(record.vocabulary, record.wordId);
		if (!word) {
			word = createWord(record.vocabulary, -1, false);
			store.words.push(word);
			lookup = createLookup(store);
		}
		const direction = weightDirection(record.direction);
		word.weights[direction] = nextWeight(word.weights[direction], record.result);
		applied.add(record.questionId);
		store.appliedQuestionIds.push(record.questionId);
	}
	return store;
}

export function findTrackedWord(store: WeightStore): (word: WordText, wordId?: string) => TrackedWord | undefined {
	return createLookup(store);
}

/**
 * Draws (word, direction) pairs with probability proportional to their weights,
 * using each word at most once per session.
 */
export function drawWeightedQuestions(
	entries: VocabularyEntry[],
	questionCount: number,
	store: WeightStore,
	random: () => number = Math.random,
): DrawnQuestion[] {
	const lookup = createLookup(store);
	const candidates = entries.flatMap((entry, index) => {
		const word = lookup(entry);
		const group = word?.id ?? `entry-${index}`;
		return (['zh-to-ja', 'kana-to-zh'] as const).map((direction) => {
			const weight = word?.weights[weightDirection(direction)] ?? INITIAL_WEIGHT;
			// Exponential race: sorting by -ln(u) / w gives weighted sampling without replacement.
			return { entry, index, group, direction, rank: -Math.log(1 - random()) / weight };
		});
	}).sort((a, b) => a.rank - b.rank);

	const drawn: DrawnQuestion[] = [];
	const usedGroups = new Set<string>();
	const usedRows = new Set<number>();
	const take = (candidate: (typeof candidates)[number]) => {
		usedGroups.add(candidate.group);
		usedRows.add(candidate.index);
		drawn.push({ vocabulary: candidate.entry, direction: candidate.direction });
	};
	for (const candidate of candidates) {
		if (drawn.length === questionCount) {
			return drawn;
		}
		if (!usedGroups.has(candidate.group)) {
			take(candidate);
		}
	}
	// Only reached when identical duplicate rows are needed to fill the session.
	for (const candidate of candidates) {
		if (drawn.length === questionCount) {
			break;
		}
		if (!usedRows.has(candidate.index)) {
			take(candidate);
		}
	}
	return drawn;
}

export interface ErrorStat {
	japanese: string;
	kana: string;
	chinese: string;
	direction: WeightDirection;
	attempts: number;
	wrong: number;
	partial: number;
	rate: number;
}

/**
 * Lists active word and direction pairs that have been answered wrong at least once,
 * ordered from the highest error rate. Skipped questions count as wrong.
 */
export function summarizeErrors(store: WeightStore, history: PracticeRecord[]): ErrorStat[] {
	const lookup = createLookup(store);
	const stats = new Map<string, ErrorStat & { word: TrackedWord }>();
	for (const record of history) {
		if (!isUsableRecord(record)) {
			continue;
		}
		const word = lookup(record.vocabulary, record.wordId);
		if (!word?.active) {
			continue;
		}
		const direction = weightDirection(record.direction);
		const key = `${word.id}\0${direction}`;
		const stat = stats.get(key) ?? {
			word,
			japanese: word.japanese,
			kana: word.kana,
			chinese: word.chinese,
			direction,
			attempts: 0,
			wrong: 0,
			partial: 0,
			rate: 0,
		};
		stat.attempts++;
		if (record.result === 0) {
			stat.wrong++;
		} else if (record.result === 2) {
			stat.partial++;
		}
		stats.set(key, stat);
	}
	return [...stats.values()]
		.filter((stat) => stat.wrong > 0)
		.map(({ word, ...stat }) => ({ ...stat, rate: stat.wrong / stat.attempts }))
		.sort((left, right) => right.rate - left.rate || right.wrong - left.wrong || right.attempts - left.attempts
			|| left.japanese.localeCompare(right.japanese, 'ja'));
}

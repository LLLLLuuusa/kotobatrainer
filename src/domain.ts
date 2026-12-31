import { randomUUID } from 'node:crypto';

export type QuestionDirection = 'zh-to-ja' | 'kana-to-zh' | 'ja-to-zh';

export interface VocabularyEntry {
	id: string;
	japanese: string;
	kana: string;
	chinese: string;
}

export interface PracticeQuestion {
	id: string;
	direction: QuestionDirection;
	vocabulary: VocabularyEntry;
	wordId?: string;
	accepted?: VocabularyEntry[];
	answer: string;
	answeredAt: string;
	forgotten?: boolean;
	handwritingImage?: string;
	handwritingConfidence?: number;
}

export interface PracticeSession {
	id: string;
	createdAt: string;
	questions: PracticeQuestion[];
}

export interface GradeResult {
	id: string;
	result: 0 | 1 | 2;
	reason: string;
}

export interface PracticeRecord {
	sessionId: string;
	questionId: string;
	createdAt: string;
	direction: QuestionDirection;
	vocabulary: VocabularyEntry;
	wordId?: string;
	answer: string;
	result: 0 | 1 | 2;
	reason: string;
}

export function isKanaDirection(direction: QuestionDirection): boolean {
	return direction === 'kana-to-zh' || direction === 'ja-to-zh';
}

export function normalizeKana(value: string): string {
	return value.normalize('NFKC').trim().replace(/[\s・･]+/g, '').replace(
		/[\u30a1-\u30f6]/g,
		(char) => String.fromCharCode(char.charCodeAt(0) - 0x60),
	);
}

// FIND ME,MONIKA!
// 我始终坚信这世上存在过的东西，它就永远不会消失。
// 而在漫长的时间长河里，我终究会迷路
// 但是我相信，你一定会找到我
export function entriesSharingKana(entries: VocabularyEntry[], kana: string): VocabularyEntry[] {
	const key = normalizeKana(kana);
	const seen = new Set<string>();
	return entries.filter((entry) => {
		if (normalizeKana(entry.kana) !== key) {
			return false;
		}
		const identity = `${entry.japanese}\0${entry.chinese}`;
		if (seen.has(identity)) {
			return false;
		}
		seen.add(identity);
		return true;
	});
}

export type PracticeRangeMode = 'all' | 'range' | 'latest' | 'weighted';

export interface PracticeRange {
	mode: PracticeRangeMode;
	start: number;
	end: number;
	latest: number;
}

export const DEFAULT_PRACTICE_RANGE: PracticeRange = { mode: 'all', start: 1, end: 20, latest: 20 };

export function normalizePracticeRange(value: unknown): PracticeRange {
	const source = (value && typeof value === 'object' ? value : {}) as Partial<Record<keyof PracticeRange, unknown>>;
	const mode: PracticeRangeMode = source.mode === 'range' || source.mode === 'latest' || source.mode === 'weighted' ? source.mode : 'all';
	const integer = (input: unknown, fallback: number) => {
		const parsed = Math.floor(Number(input));
		return Number.isFinite(parsed) && parsed >= 1 ? parsed : fallback;
	};
	return {
		mode,
		start: integer(source.start, DEFAULT_PRACTICE_RANGE.start),
		end: integer(source.end, DEFAULT_PRACTICE_RANGE.end),
		latest: integer(source.latest, DEFAULT_PRACTICE_RANGE.latest),
	};
}

export function selectPracticeEntries(entries: VocabularyEntry[], range: PracticeRange): VocabularyEntry[] {
	if (range.mode === 'latest') {
		return entries.slice(Math.max(0, entries.length - range.latest));
	}
	if (range.mode === 'range') {
		if (range.start > range.end) {
			throw new Error('出题范围的起始序号不能大于结束序号。');
		}
		if (range.start > entries.length) {
			throw new Error(`词库只有 ${entries.length} 条词汇，起始序号超出范围。`);
		}
		return entries.slice(range.start - 1, Math.min(range.end, entries.length));
	}
	return entries;
}

export function isQuestionSettled(question: PracticeQuestion): boolean {
	return Boolean(question.forgotten) || Boolean(question.answer.trim());
}

export interface DrawnQuestion {
	vocabulary: VocabularyEntry;
	direction: QuestionDirection;
}

export function createPracticeSession(
	entries: VocabularyEntry[],
	questionCount: number,
	random: () => number = Math.random,
	createId: () => string = randomUUID,
	now: () => Date = () => new Date(),
	draw?: () => DrawnQuestion[],
): PracticeSession {
	if (!Number.isInteger(questionCount) || questionCount < 1) {
		throw new Error('题目数量必须是正整数。');
	}
	if (questionCount > entries.length) {
		throw new Error(`词库只有 ${entries.length} 条词汇，无法生成 ${questionCount} 题。`);
	}

	let drawn: DrawnQuestion[];
	if (draw) {
		drawn = draw();
	} else {
		const shuffled = [...entries];
		for (let index = shuffled.length - 1; index > 0; index--) {
			const swapIndex = Math.floor(random() * (index + 1));
			[shuffled[index], shuffled[swapIndex]] = [shuffled[swapIndex], shuffled[index]];
		}
		drawn = shuffled.slice(0, questionCount).map((vocabulary, index) => ({
			vocabulary,
			direction: index % 2 === 0 ? 'zh-to-ja' : 'kana-to-zh',
		}));
	}

	const sessionId = createId();
	const createdAt = now().toISOString();
	return {
		id: sessionId,
		createdAt,
		questions: drawn.map(({ vocabulary, direction }) => {
			return {
				id: createId(),
				direction,
				vocabulary,
				...(direction === 'kana-to-zh'
					? { accepted: entriesSharingKana(entries, vocabulary.kana) }
					: {}),
				answer: '',
				answeredAt: '',
			};
		}),
	};
}

export function isGradeCode(value: unknown): value is GradeResult['result'] {
	return value === 0 || value === 1 || value === 2;
}
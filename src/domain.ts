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

export function isQuestionSettled(question: PracticeQuestion): boolean {
	return Boolean(question.forgotten) || Boolean(question.answer.trim());
}

export function createPracticeSession(
	entries: VocabularyEntry[],
	questionCount: number,
	random: () => number = Math.random,
	createId: () => string = randomUUID,
	now: () => Date = () => new Date(),
): PracticeSession {
	if (!Number.isInteger(questionCount) || questionCount < 1) {
		throw new Error('题目数量必须是正整数。');
	}
	if (questionCount > entries.length) {
		throw new Error(`词库只有 ${entries.length} 条词汇，无法生成 ${questionCount} 题。`);
	}

	const shuffled = [...entries];
	for (let index = shuffled.length - 1; index > 0; index--) {
		const swapIndex = Math.floor(random() * (index + 1));
		[shuffled[index], shuffled[swapIndex]] = [shuffled[swapIndex], shuffled[index]];
	}

	const sessionId = createId();
	const createdAt = now().toISOString();
	return {
		id: sessionId,
		createdAt,
		questions: shuffled.slice(0, questionCount).map((vocabulary, index) => {
			const direction: QuestionDirection = index % 2 === 0 ? 'zh-to-ja' : 'kana-to-zh';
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
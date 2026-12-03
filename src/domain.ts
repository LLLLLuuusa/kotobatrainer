import { randomUUID } from 'node:crypto';

export type QuestionDirection = 'zh-to-ja' | 'ja-to-zh';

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
	answer: string;
	answeredAt: string;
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
		questions: shuffled.slice(0, questionCount).map((vocabulary, index) => ({
			id: createId(),
			direction: index % 2 === 0 ? 'zh-to-ja' : 'ja-to-zh',
			vocabulary,
			answer: '',
			answeredAt: '',
		})),
	};
}

export function isGradeCode(value: unknown): value is GradeResult['result'] {
	return value === 0 || value === 1 || value === 2;
}
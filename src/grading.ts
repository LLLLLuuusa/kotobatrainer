import type { GradeResult, PracticeSession } from './domain';
import { isGradeCode } from './domain';

export const GRADING_RULES = `你是一名日语词汇学习助手。你的任务是判断用户是否理解目标日语词汇的基本含义，不要使用字符串完全匹配。

中文 → 日语：接受合理的日语同义词、替代表达，以及平假名、片假名、汉字等合理写法。用户手写「せんせい」对应参考「先生」时应判为正确；用户手写「トイレ」对应“厕所”也应判为正确。
日语 → 中文：接受中文同义词和合理具体表达。答案相关但过于宽泛或不准确时判为部分正确；明显不符时判为错误。

结果代码：0=错误，1=正确，2=部分正确。每题独立判断并提供简短中文理由。只返回 JSON，不要添加其他内容，格式为：
{"session_id":"会话ID","results":[{"id":"题目ID","result":0,"reason":"简短理由"}]}`;

export function buildGradingPrompt(session: PracticeSession): string {
	const questions = session.questions.map((question, index) => ({
		id: question.id,
		direction: question.direction === 'zh-to-ja' ? '中文 → 日语' : '日语 → 中文',
		question: question.direction === 'zh-to-ja'
			? `${question.vocabulary.chinese} → 日语`
			: `${question.vocabulary.japanese} → 中文`,
		reference: {
			japanese: question.vocabulary.japanese,
			kana: question.vocabulary.kana,
			chinese: question.vocabulary.chinese,
		},
		userAnswer: question.answer,
		order: index + 1,
	}));

	return `${GRADING_RULES}\n\n当前练习数据：\n${JSON.stringify({ session_id: session.id, questions }, null, 2)}`;
}

function extractJson(text: string): unknown {
	const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
	const candidates = [fenced?.[1], text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)].filter(
		(candidate): candidate is string => Boolean(candidate),
	);
	for (const candidate of candidates) {
		try {
			return JSON.parse(candidate) as unknown;
		} catch {
			continue;
		}
	}
	throw new Error('无法解析阅卷结果。请粘贴有效 JSON，或让 AI 按指定格式重新输出。');
}

export function parseGradeResponse(text: string, session: PracticeSession): GradeResult[] {
	const parsed = extractJson(text);
	if (!parsed || typeof parsed !== 'object') {
		throw new Error('阅卷结果必须是 JSON 对象。');
	}
	const payload = parsed as { session_id?: unknown; results?: unknown };
	if (payload.session_id !== session.id) {
		throw new Error('阅卷结果的 session_id 与当前练习不一致。');
	}
	if (!Array.isArray(payload.results)) {
		throw new Error('阅卷结果缺少 results 数组。');
	}

	const expectedIds = new Set(session.questions.map((question) => question.id));
	const seen = new Set<string>();
	const results: GradeResult[] = [];
	for (const value of payload.results) {
		if (!value || typeof value !== 'object') {
			throw new Error('阅卷结果中包含无效题目。');
		}
		const item = value as { id?: unknown; result?: unknown; reason?: unknown };
		if (typeof item.id !== 'string' || !expectedIds.has(item.id)) {
			throw new Error('阅卷结果包含未知题目 ID。');
		}
		if (seen.has(item.id)) {
			throw new Error(`题目 ${item.id} 在阅卷结果中重复。`);
		}
		if (!isGradeCode(item.result)) {
			throw new Error(`题目 ${item.id} 的 result 必须是 0、1 或 2。`);
		}
		if (typeof item.reason !== 'string' || !item.reason.trim()) {
			throw new Error(`题目 ${item.id} 缺少判断理由。`);
		}
		seen.add(item.id);
		results.push({ id: item.id, result: item.result, reason: item.reason.trim() });
	}
	if (seen.size !== expectedIds.size) {
		throw new Error('阅卷结果不完整，请确保每道题都有判定后重新提交。');
	}
	return results;
}

function chatCompletionsUrl(baseUrl: string): string {
	const url = new URL(baseUrl);
	if (!url.pathname.endsWith('/chat/completions')) {
		url.pathname = `${url.pathname.replace(/\/$/, '')}/chat/completions`;
	}
	return url.toString();
}

export async function requestAiGrading(
	baseUrl: string,
	model: string,
	apiKey: string,
	session: PracticeSession,
): Promise<string> {
	let response: Response;
	try {
		response = await fetch(chatCompletionsUrl(baseUrl), {
			method: 'POST',
			headers: {
				'Content-Type': 'application/json',
				...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
			},
			body: JSON.stringify({
				model,
				temperature: 0.2,
				messages: [
					{ role: 'system', content: GRADING_RULES },
					{ role: 'user', content: buildGradingPrompt(session) },
				],
			}),
		});
	} catch (error) {
		throw new Error(`连接 AI 服务失败：${error instanceof Error ? error.message : String(error)}`);
	}
	if (!response.ok) {
		throw new Error(`AI 服务返回 HTTP ${response.status}：${(await response.text()).slice(0, 300)}`);
	}
	const body = await response.json() as {
		choices?: Array<{ message?: { content?: unknown } }>;
	};
	const content = body.choices?.[0]?.message?.content;
	if (typeof content === 'string') {
		return content;
	}
	if (Array.isArray(content)) {
		return content.map((part) => {
			if (part && typeof part === 'object' && 'text' in part) {
				return String((part as { text: unknown }).text);
			}
			return '';
		}).join('');
	}
	throw new Error('AI 服务未返回可读的阅卷内容。');
}
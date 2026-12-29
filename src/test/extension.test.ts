import * as assert from 'assert';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import ExcelJS from 'exceljs';
import { PNG } from 'pngjs';
import { createPracticeSession, normalizePracticeRange, selectPracticeEntries, type PracticeSession } from '../domain';
import { buildGradingPrompt, finalizeGrades, parseGradeResponse } from '../grading';
import { JapaneseHandwritingRecognizer } from '../handwriting';
import { parseVocabularyWorkbook } from '../workbook';

const vocabulary = [
	{ id: 'v1', japanese: '先生', kana: 'せんせい', chinese: '老师' },
	{ id: 'v2', japanese: 'お手洗い', kana: 'おてあらい', chinese: '厕所' },
	{ id: 'v3', japanese: 'コート', kana: 'こーと', chinese: '外套' },
];

async function createWorkbook(headers: string[], rows: string[][]): Promise<Uint8Array> {
	const workbook = new ExcelJS.Workbook();
	const sheet = workbook.addWorksheet('词汇表');
	sheet.addRow(headers);
	rows.forEach((row) => sheet.addRow(row));
	return await workbook.xlsx.writeBuffer() as unknown as Uint8Array;
}

suite('KotobaTrainer domain', () => {
	test('rejects a cleared handwriting canvas before initializing OCR', async () => {
		const image = new PNG({ width: 8, height: 8 });
		image.data.fill(255);
		const dataUrl = `data:image/png;base64,${PNG.sync.write(image).toString('base64')}`;
		const storagePath = await mkdtemp(path.join(tmpdir(), 'kotobatrainer-ocr-'));
		try {
			const recognizer = new JapaneseHandwritingRecognizer(storagePath);
			await assert.rejects(recognizer.recognize(dataUrl), /画板内容为空/);
			const logPath = path.join(storagePath, 'logs', 'handwriting-diagnostics.jsonl');
			const diagnostics = await readFile(logPath, 'utf8');
			assert.match(diagnostics, /recognition\.started/);
			assert.match(diagnostics, /recognition\.failed/);
			assert.ok(!diagnostics.includes(dataUrl));
		} finally {
			await rm(storagePath, { recursive: true, force: true });
		}
	});

	test('imports the maintained workbook headers and ignores blank rows', async () => {
		const bytes = await createWorkbook(['日语', '假名', '中文意思'], [
			['先生', 'せんせい', '老师'],
			['', '', ''],
			['コート', 'こーと', '外套'],
		]);
		const parsed = await parseVocabularyWorkbook(bytes);
		assert.deepStrictEqual(parsed.map(({ japanese, kana, chinese }) => ({ japanese, kana, chinese })), [
			{ japanese: '先生', kana: 'せんせい', chinese: '老师' },
			{ japanese: 'コート', kana: 'こーと', chinese: '外套' },
		]);
	});

	test('rejects a workbook that does not have all required headers', async () => {
		const bytes = await createWorkbook(['日语', '假名', '释义'], [['先生', 'せんせい', '老师']]);
		await assert.rejects(parseVocabularyWorkbook(bytes), /缺少必需表头/);
	});

	test('rejects partially filled vocabulary rows instead of silently dropping them', async () => {
		const bytes = await createWorkbook(['日语', '假名', '中文意思'], [['先生', '', '老师']]);
		await assert.rejects(parseVocabularyWorkbook(bytes), /第 2 行缺少：假名/);
	});

	test('creates unique questions without sampling a vocabulary item twice', () => {
		let nextId = 0;
		const session = createPracticeSession(vocabulary, 3, () => 0.3, () => `id-${nextId++}`, () => new Date('2026-09-30T00:00:00.000Z'));
		assert.strictEqual(session.questions.length, 3);
		assert.strictEqual(new Set(session.questions.map((question) => question.id)).size, 3);
		assert.strictEqual(new Set(session.questions.map((question) => question.vocabulary.id)).size, 3);
		assert.deepStrictEqual(session.questions.map((question) => question.direction), ['zh-to-ja', 'kana-to-zh', 'zh-to-ja']);
		assert.strictEqual(session.createdAt, '2026-09-30T00:00:00.000Z');
	});

	test('limits practice entries to the configured range', () => {
		const words = Array.from({ length: 10 }, (_, index) => ({ id: `w${index + 1}`, japanese: `語${index + 1}`, kana: `ご${index + 1}`, chinese: `词${index + 1}` }));
		const ids = (range: Parameters<typeof selectPracticeEntries>[1]) => selectPracticeEntries(words, range).map((entry) => entry.id);
		assert.strictEqual(ids({ mode: 'all', start: 1, end: 1, latest: 1 }).length, 10);
		assert.deepStrictEqual(ids({ mode: 'latest', start: 1, end: 1, latest: 3 }), ['w8', 'w9', 'w10']);
		assert.deepStrictEqual(ids({ mode: 'range', start: 4, end: 6, latest: 1 }), ['w4', 'w5', 'w6']);
		assert.deepStrictEqual(ids({ mode: 'range', start: 9, end: 50, latest: 1 }), ['w9', 'w10']);
		assert.throws(() => ids({ mode: 'range', start: 6, end: 4, latest: 1 }), /起始序号不能大于结束序号/);
		assert.throws(() => ids({ mode: 'range', start: 11, end: 12, latest: 1 }), /超出范围/);
		assert.deepStrictEqual(normalizePracticeRange({ mode: 'bogus', start: -3, latest: '5' }), { mode: 'all', start: 1, end: 20, latest: 5 });
	});

	test('rejects question counts larger than the vocabulary', () => {
		assert.throws(() => createPracticeSession(vocabulary, 4), /无法生成/);
	});

	test('builds a shared semantic grading prompt with all answer references', () => {
		let nextId = 0;
		const session = createPracticeSession(vocabulary, 2, () => 0, () => `id-${nextId++}`);
		session.questions[0].answer = 'せんせい';
		session.questions[1].answer = '风衣';
		const prompt = buildGradingPrompt(session);
		assert.match(prompt, new RegExp(session.id));
		assert.match(prompt, /接受合理的日语同义词/);
		assert.match(prompt, /「せんせい」对应参考「先生」时应判为正确/);
		assert.match(prompt, /「トイレ」对应“厕所”也应判为正确/);
		assert.match(prompt, /假名 → 中文/);
		assert.match(prompt, /风衣/);
	});

	test('accepts any vocabulary entry that shares the prompted kana', () => {
		const entries = [
			{ id: 'hashi-bridge', japanese: '橋', kana: 'はし', chinese: '桥' },
			{ id: 'hashi-chopsticks', japanese: '箸', kana: 'ハシ', chinese: '筷子' },
		];
		let nextId = 0;
		const session = createPracticeSession(entries, 2, () => 0.99, () => `id-${nextId++}`);
		const kanaQuestion = session.questions[1];
		assert.strictEqual(kanaQuestion.direction, 'kana-to-zh');
		assert.deepStrictEqual(kanaQuestion.accepted?.map((entry) => entry.japanese), ['橋', '箸']);
		kanaQuestion.answer = '筷子';
		const prompt = buildGradingPrompt(session);
		assert.match(prompt, /はし → 中文|ハシ → 中文/);
		assert.match(prompt, /筷子/);
		assert.match(prompt, /箸/);
		assert.doesNotMatch(prompt, /橋 → 中文/);
		const graded = finalizeGrades(session, [{ id: kanaQuestion.id, result: 0, reason: '与桥不符。' }, { id: session.questions[0].id, result: 1, reason: '正确。' }]);
		assert.strictEqual(graded.find((result) => result.id === kanaQuestion.id)?.result, 1);
		assert.match(graded.find((result) => result.id === kanaQuestion.id)?.reason ?? '', /箸/);
	});

	test('marks a forgotten question wrong and leaves it out of the grading prompt', () => {
		const session: PracticeSession = {
			id: 'session-forgot',
			createdAt: '2026-12-15T00:00:00.000Z',
			questions: [
				{
					id: 'kept',
					direction: 'zh-to-ja',
					vocabulary: vocabulary[0],
					answer: 'せんせい',
					answeredAt: '2026-12-15T00:00:00.000Z',
				},
				{
					id: 'forgot',
					direction: 'kana-to-zh',
					vocabulary: vocabulary[1],
					accepted: [vocabulary[1]],
					answer: '',
					answeredAt: '2026-12-15T00:00:01.000Z',
					forgotten: true,
				},
			],
		};
		const prompt = buildGradingPrompt(session);
		assert.match(prompt, /"id": "kept"/);
		assert.doesNotMatch(prompt, /"id": "forgot"/);
		const graded = finalizeGrades(session, [{ id: 'kept', result: 1, reason: '写法正确。' }]);
		assert.deepStrictEqual(graded.map((result) => result.result), [1, 0]);
		assert.strictEqual(graded[1].reason, '跳过');
	});

	test('parses fenced grading JSON and maps results by unique question id', () => {
		let nextId = 0;
		const session = createPracticeSession(vocabulary, 2, () => 0, () => `id-${nextId++}`);
		const response = '```json\n' + JSON.stringify({
			session_id: session.id,
			results: session.questions.map((question, index) => ({
				id: question.id,
				result: index === 0 ? 1 : 2,
				reason: '语义符合。',
			})),
		}) + '\n```';
		const parsed = parseGradeResponse(response, session);
		assert.deepStrictEqual(parsed.map((result) => result.result), [1, 2]);
	});

	test('rejects mismatched sessions, duplicate ids, unknown ids, invalid scores, and incomplete results', () => {
		let nextId = 0;
		const session = createPracticeSession(vocabulary, 2, () => 0, () => `id-${nextId++}`);
		const [first, second] = session.questions;
		const responseFor = (results: unknown[], sessionId = session.id) => JSON.stringify({ session_id: sessionId, results });
		const grade = (id: string, result: number = 1) => ({ id, result, reason: '说明。' });
		assert.throws(() => parseGradeResponse(responseFor([grade(first.id), grade(second.id)], 'other'), session), /不一致/);
		assert.throws(() => parseGradeResponse(responseFor([grade(first.id), grade(first.id)]), session), /重复/);
		assert.throws(() => parseGradeResponse(responseFor([grade('unknown'), grade(second.id)]), session), /未知题目 ID/);
		assert.throws(() => parseGradeResponse(responseFor([grade(first.id, 3), grade(second.id)]), session), /必须是 0、1 或 2/);
		assert.throws(() => parseGradeResponse(responseFor([grade(first.id)]), session), /不完整/);
	});
});

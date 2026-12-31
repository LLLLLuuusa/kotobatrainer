import * as assert from 'assert';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import ExcelJS from 'exceljs';
import * as vscode from 'vscode';
import { createPracticeSession, normalizePracticeRange, selectPracticeEntries, type PracticeRecord, type QuestionDirection, type VocabularyEntry } from '../domain';
import { TrainerStorage } from '../storage';
import { TrainerViewProvider } from '../viewProvider';
import { drawWeightedQuestions, findTrackedWord, INITIAL_WEIGHT, MAX_WEIGHT, MIN_WEIGHT, nextWeight, summarizeErrors, syncWeights, type WeightStore } from '../weights';

type Row = [string, string, string];
const teacher: Row = ['先生', 'せんせい', '老师'];
const toilet: Row = ['お手洗い', 'おてあらい', '厕所'];
const coat: Row = ['コート', 'こーと', '外套'];
const water: Row = ['みず', 'みず', '水'];
const paper: Row = ['新聞', 'しんぶｎ', '报纸'];

function sheet(...rows: Row[]): VocabularyEntry[] {
	return rows.map(([japanese, kana, chinese], index) => ({ id: `row-${index + 2}`, japanese, kana, chinese }));
}

let sequence = 0;
function record(vocabulary: VocabularyEntry, direction: QuestionDirection, result: 0 | 1 | 2, wordId?: string): PracticeRecord {
	return { sessionId: 's', questionId: `q${sequence++}`, createdAt: '', direction, vocabulary, wordId, answer: 'a', result, reason: 'r' };
}

function lookup(store: WeightStore, row: Row) {
	const word = findTrackedWord(store)(sheet(row)[0]);
	assert.ok(word, `missing ${row[0]}`);
	return word;
}

suite('KotobaTrainer weights', () => {
	test('accepts the weighted mode and uses the whole vocabulary', () => {
		const range = normalizePracticeRange({ mode: 'weighted' });
		assert.strictEqual(range.mode, 'weighted');
		assert.strictEqual(selectPracticeEntries(sheet(teacher, coat), range).length, 2);
	});

	test('adjusts only the answered direction', () => {
		const entries = sheet(teacher);
		const history = [record(entries[0], 'zh-to-ja', 0)];
		const store = syncWeights(undefined, entries, history);
		const raised = lookup(store, teacher).weights['zh-to-ja'];
		assert.ok(raised > INITIAL_WEIGHT);
		assert.strictEqual(lookup(store, teacher).weights['ja-to-zh'], INITIAL_WEIGHT);

		history.push(record(entries[0], 'zh-to-ja', 2), record(entries[0], 'ja-to-zh', 1));
		syncWeights(store, entries, history);
		syncWeights(store, entries, history);
		const { weights } = lookup(store, teacher);
		assert.strictEqual(weights['zh-to-ja'], raised);
		assert.strictEqual(weights['ja-to-zh'], nextWeight(INITIAL_WEIGHT, 1));
		assert.ok(weights['ja-to-zh'] < INITIAL_WEIGHT);

		history.push(record(entries[0], 'kana-to-zh', 1));
		syncWeights(store, entries, history);
		assert.strictEqual(weights['ja-to-zh'], nextWeight(nextWeight(INITIAL_WEIGHT, 1), 1));

		assert.strictEqual(nextWeight(MAX_WEIGHT, 0), MAX_WEIGHT);
		assert.strictEqual(nextWeight(MIN_WEIGHT, 1), MIN_WEIGHT);
	});

	test('draws heavier word and direction pairs more often without repeating words', () => {
		const entries = sheet(teacher, toilet, coat, water);
		const history = [
			record(entries[0], 'kana-to-zh', 0), record(entries[0], 'kana-to-zh', 0), record(entries[0], 'kana-to-zh', 0),
			record(entries[0], 'zh-to-ja', 1), record(entries[0], 'zh-to-ja', 1),
		];
		const store = syncWeights(undefined, entries, history);
		let seed = 42;
		const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
		const counts = new Map<string, number>();
		for (let i = 0; i < 4000; i++) {
			const [drawn] = drawWeightedQuestions(entries, 1, store, random);
			const key = `${drawn.vocabulary.japanese}:${drawn.direction}`;
			counts.set(key, (counts.get(key) ?? 0) + 1);
		}
		const count = (key: string) => counts.get(key) ?? 0;
		assert.ok(count('先生:kana-to-zh') > count('コート:kana-to-zh') * 2.5);
		assert.ok(count('先生:zh-to-ja') < count('コート:zh-to-ja') * 0.75);

		const session = createPracticeSession(entries, 4, random, undefined, undefined, () => drawWeightedQuestions(entries, 4, store, random));
		assert.strictEqual(new Set(session.questions.map((question) => question.vocabulary.id)).size, 4);
		assert.strictEqual(drawWeightedQuestions(sheet(teacher, teacher, coat), 3, store, random).length, 3);
	});

	test('keeps weights when rows are inserted, moved, edited, deleted, and restored', () => {
		let entries = sheet(teacher, toilet, coat, water, paper);
		const history = entries.map((entry) => record(entry, 'zh-to-ja', 0));
		const store = syncWeights(undefined, entries, history);
		const ids = [teacher, toilet, coat, water, paper].map((row) => lookup(store, row).id);
		const raised = nextWeight(INITIAL_WEIGHT, 0);

		const inserted: Row = ['学生', 'がくせい', '学生'];
		const appended: Row = ['友達', 'ともだち', '朋友'];
		const editedTeacher: Row = ['先生', 'せんせい', '医生或教师'];
		const editedWater: Row = ['水', 'みず', '水'];
		const editedPaper: Row = ['新聞', 'しんぶん', '报纸'];
		const editedToilet: Row = ['お手洗い', 'おてあらいい', '厕所/洗手间'];
		entries = sheet(editedPaper, inserted, editedWater, editedToilet, editedTeacher, appended);
		syncWeights(store, entries, history);

		[editedTeacher, editedToilet, null, editedWater, editedPaper].forEach((row, index) => {
			if (row) {
				const word = lookup(store, row);
				assert.strictEqual(word.id, ids[index]);
				assert.strictEqual(word.weights['zh-to-ja'], raised);
			}
		});
		assert.strictEqual(lookup(store, inserted).weights['zh-to-ja'], INITIAL_WEIGHT);
		assert.strictEqual(lookup(store, appended).weights['zh-to-ja'], INITIAL_WEIGHT);
		assert.strictEqual(lookup(store, coat).active, false);

		// A grade for a question drawn before the edit still reaches the same word.
		history.push(record(sheet(teacher)[0], 'zh-to-ja', 0, ids[0]));
		syncWeights(store, sheet(coat, editedTeacher), history);
		assert.strictEqual(lookup(store, coat).id, ids[2]);
		assert.strictEqual(lookup(store, coat).weights['zh-to-ja'], raised);
		assert.strictEqual(lookup(store, editedTeacher).weights['zh-to-ja'], nextWeight(raised, 0));
	});

	test('does not hand weights to unrelated homophones or synonyms', () => {
		const bridge: Row = ['橋', 'はし', '桥'];
		const library: Row = ['図書館', 'としょかん', '图书馆'];
		const store = syncWeights(undefined, sheet(bridge, library), []);
		const chopsticks: Row = ['箸', 'はし', '筷子'];
		const readingRoom: Row = ['図書室', 'としょしつ', '图书馆'];
		syncWeights(store, sheet(chopsticks, readingRoom), []);
		assert.notStrictEqual(lookup(store, chopsticks).id, lookup(store, bridge).id);
		assert.notStrictEqual(lookup(store, readingRoom).id, lookup(store, library).id);
	});

	test('carries earlier history across edits made before weights existed', () => {
		const [oldTasty, tasty, oldWater] = sheet(['美味しい', 'おいしい', '好吃的'], ['美味しい', 'おいしい', '美味/好吃的'], water);
		const current = sheet(['美味しい', 'おいしい', '美味/好吃的'], ['水', 'みず', '水']);
		const store = syncWeights(undefined, current, [record(oldTasty, 'zh-to-ja', 0), record(oldWater, 'zh-to-ja', 0), record(tasty, 'zh-to-ja', 0)]);
		assert.strictEqual(store.words.length, 2);
		assert.strictEqual(store.words[0].weights['zh-to-ja'], nextWeight(nextWeight(INITIAL_WEIGHT, 0), 0));
		assert.strictEqual(store.words[1].weights['zh-to-ja'], nextWeight(INITIAL_WEIGHT, 0));
	});

	test('lists words with wrong answers from the highest error rate', () => {
		const entries = sheet(teacher, coat, water);
		const history = [
			record(entries[0], 'zh-to-ja', 0),
			record(entries[0], 'zh-to-ja', 1),
			record(entries[1], 'kana-to-zh', 0),
			record(entries[1], 'kana-to-zh', 0),
			record(entries[2], 'zh-to-ja', 1),
			record(entries[2], 'ja-to-zh', 2),
		];
		const store = syncWeights(undefined, entries, history);
		const listed = summarizeErrors(store, history);
		assert.deepStrictEqual(listed.map((item) => [item.japanese, item.direction, item.wrong, item.attempts, item.rate]), [
			['コート', 'ja-to-zh', 2, 2, 1],
			['先生', 'zh-to-ja', 1, 2, 0.5],
		]);

		const edited: Row = ['コート', 'こーと', '风衣'];
		history.push(record(sheet(edited)[0], 'kana-to-zh', 1, lookup(store, coat).id));
		syncWeights(store, sheet(teacher, edited), history);
		const afterEdit = summarizeErrors(store, history);
		assert.deepStrictEqual(afterEdit.map((item) => [item.japanese, item.chinese, item.wrong, item.attempts]), [
			['コート', '风衣', 2, 3],
			['先生', '老师', 1, 2],
		]);
	});

	test('records weights through a practice session and survives a restart', async () => {
		const directory = await mkdtemp(path.join(tmpdir(), 'kotobatrainer-weights-'));
		const workbookPath = path.join(directory, 'words.xlsx');
		const writeWorkbook = async (rows: Row[]) => {
			const workbook = new ExcelJS.Workbook();
			workbook.addWorksheet('词汇表').addRows([['日语', '假名', '中文意思'], ...rows]);
			await workbook.xlsx.writeFile(workbookPath);
		};
		const uri = vscode.Uri.file(directory);
		const storage = new TrainerStorage(uri);
		const open = async () => {
			const context = { globalStorageUri: uri, extensionUri: uri, subscriptions: [] } as unknown as vscode.ExtensionContext;
			const provider = new TrainerViewProvider(context, storage);
			await provider.initialize();
			return (message: object) => (provider as unknown as { handleMessage(message: object): Promise<void> }).handleMessage(message);
		};
		const readWeights = async () => JSON.parse(await readFile(path.join(directory, 'weights.json'), 'utf8')) as WeightStore;
		try {
			await writeWorkbook([teacher, coat]);
			await writeFile(storage.configurationPath, JSON.stringify({ vocabularyUri: workbookPath }));
			const send = await open();
			await send({ type: 'startSession', count: 2, range: { mode: 'weighted' } });
			const { session } = await storage.loadProgress();
			assert.ok(session);
			for (const question of session.questions) {
				assert.ok(question.wordId);
				await send({ type: 'forget', questionId: question.id });
			}
			const edited: Row = ['先生', 'せんせい', '教师'];
			await writeWorkbook([toilet, coat, edited]);
			await send({ type: 'manualGrade', response: '' });

			const reopened = await open();
			await reopened({ type: 'newSession' });
			const store = await readWeights();
			const raised = nextWeight(INITIAL_WEIGHT, 0);
			for (const row of [edited, coat]) {
				const values = Object.values(lookup(store, row).weights).sort();
				assert.deepStrictEqual(values, [INITIAL_WEIGHT, raised]);
			}
			await reopened({ type: 'startSession', count: 3 });
			assert.strictEqual((await storage.loadProgress()).session?.questions.length, 3);
			assert.strictEqual((await storage.loadConfiguration('')).practiceRange.mode, 'weighted');
		} finally {
			await rm(directory, { recursive: true, force: true });
		}
	});
});

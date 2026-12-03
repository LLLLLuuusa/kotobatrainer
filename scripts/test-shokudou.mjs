import { readFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');

const imagePath = process.argv[2];
if (!imagePath) {
	console.error('Usage: node scripts/test-shokudou.mjs <image.png>');
	process.exit(1);
}

const expected = 'しょくどう';
const imageBytes = await readFile(imagePath);
const dataUrl = `data:image/png;base64,${imageBytes.toString('base64')}`;

function scoreResult(text) {
	const normalized = String(text ?? '').replace(/\s+/g, '');
	return {
		text: normalized,
		exact: normalized === expected,
		contains: normalized.includes(expected),
	};
}

async function runOpenVino() {
	const storagePath = path.join(root, '.ocr-test-storage');
	await mkdir(storagePath, { recursive: true });
	const { JapaneseHandwritingRecognizer } = require(path.join(root, 'out', 'handwriting.js'));
	const recognizer = new JapaneseHandwritingRecognizer(storagePath);
	const started = Date.now();
	const result = await recognizer.recognize(dataUrl);
	return {
		engine: 'OpenVINO handwritten-japanese-recognition-0001',
		durationMs: Date.now() - started,
		raw: result.text,
		confidence: result.confidence,
		...scoreResult(result.text),
	};
}

async function runOcrSpace(engine) {
	const form = new FormData();
	form.append('apikey', 'helloworld');
	form.append('language', 'jpn');
	form.append('OCREngine', String(engine));
	form.append('isOverlayRequired', 'false');
	form.append('filetype', 'PNG');
	form.append(
		'file',
		new Blob([imageBytes], { type: 'image/png' }),
		'shokudou.png',
	);
	const started = Date.now();
	const response = await fetch('https://api.ocr.space/parse/image', {
		method: 'POST',
		body: form,
	});
	const json = await response.json();
	const text = json?.ParsedResults?.[0]?.ParsedText ?? '';
	return {
		engine: `OCR.space Engine ${engine}`,
		durationMs: Date.now() - started,
		raw: text,
		error: json?.ErrorMessage || json?.ErrorDetails || null,
		...scoreResult(text),
	};
}

const results = [];

try {
	results.push(await runOpenVino());
} catch (error) {
	results.push({
		engine: 'OpenVINO handwritten-japanese-recognition-0001',
		error: error instanceof Error ? error.stack ?? error.message : String(error),
		exact: false,
		contains: false,
	});
}

for (const engine of [2, 3]) {
	try {
		results.push(await runOcrSpace(engine));
	} catch (error) {
		results.push({
			engine: `OCR.space Engine ${engine}`,
			error: error instanceof Error ? error.message : String(error),
			exact: false,
			contains: false,
		});
	}
}

console.log(JSON.stringify({ expected, imagePath, results }, null, 2));

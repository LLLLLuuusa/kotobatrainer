import { appendFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { PNG } from 'pngjs';

const OCR_SPACE_URL = 'https://api.ocr.space/parse/image';
const OCR_SPACE_API_KEY = 'helloworld';
const OCR_ENGINE = '1';
const LOW_CONFIDENCE = 0.45;
const DIAGNOSTICS_FILE = 'handwriting-diagnostics.jsonl';

export interface HandwritingResult {
	text: string;
	confidence: number;
}

export function getHandwritingDiagnosticsPath(storagePath: string): string {
	return path.join(storagePath, 'logs', DIAGNOSTICS_FILE);
}

function decodePngDataUrl(dataUrl: string): PNG {
	const match = /^data:image\/png;base64,([\s\S]+)$/.exec(dataUrl);
	if (!match) {
		throw new Error('画板图像格式无效，请清空后重写。');
	}
	try {
		return PNG.sync.read(Buffer.from(match[1], 'base64'));
	} catch {
		throw new Error('无法读取画板图像，请重新书写。');
	}
}

function assertHasInk(image: PNG): void {
	if (image.width < 1 || image.height < 1) {
		throw new Error('画板内容为空，请先手写答案。');
	}
	for (let y = 0; y < image.height; y++) {
		for (let x = 0; x < image.width; x++) {
			const offset = (y * image.width + x) * 4;
			const alpha = image.data[offset + 3] / 255;
			const red = image.data[offset] * alpha + 255 * (1 - alpha);
			const green = image.data[offset + 1] * alpha + 255 * (1 - alpha);
			const blue = image.data[offset + 2] * alpha + 255 * (1 - alpha);
			const grayscale = red * 0.299 + green * 0.587 + blue * 0.114;
			if (grayscale < 245) {
				return;
			}
		}
	}
	throw new Error('画板内容为空，请先手写答案。');
}

interface OcrSpaceResponse {
	OCRExitCode?: number;
	IsErroredOnProcessing?: boolean;
	ErrorMessage?: string | string[];
	ErrorDetails?: string;
	ParsedResults?: Array<{
		ParsedText?: string;
		FileParseExitCode?: number;
		ErrorMessage?: string;
	}>;
}

function formatOcrError(payload: OcrSpaceResponse): string {
	const parts = [payload.ErrorMessage, payload.ErrorDetails, payload.ParsedResults?.[0]?.ErrorMessage]
		.flatMap((value) => (Array.isArray(value) ? value : [value]))
		.map((value) => String(value ?? '').trim())
		.filter(Boolean);
	return parts[0] || 'OCR.space 识别失败，请稍后重试。';
}

async function recognizeWithOcrSpace(dataUrl: string): Promise<HandwritingResult> {
	const form = new FormData();
	form.append('apikey', OCR_SPACE_API_KEY);
	form.append('language', 'jpn');
	form.append('OCREngine', OCR_ENGINE);
	form.append('isOverlayRequired', 'false');
	form.append('scale', 'true');
	form.append('detectOrientation', 'false');
	form.append('base64Image', dataUrl);

	const response = await fetch(OCR_SPACE_URL, {
		method: 'POST',
		body: form,
	});
	if (!response.ok) {
		throw new Error(`OCR.space 请求失败（HTTP ${response.status}）。`);
	}

	const payload = await response.json() as OcrSpaceResponse;
	if (payload.IsErroredOnProcessing || payload.OCRExitCode === 3 || payload.OCRExitCode === 4) {
		throw new Error(formatOcrError(payload));
	}

	const parsed = payload.ParsedResults?.[0];
	const text = String(parsed?.ParsedText ?? '').replace(/\r?\n/g, '').trim();
	if (!text || (parsed?.FileParseExitCode !== undefined && parsed.FileParseExitCode !== 1)) {
		return { text: '', confidence: 0 };
	}

	return {
		text,
		confidence: 1,
	};
}

export class JapaneseHandwritingRecognizer {
	private attemptNumber = 0;

	constructor(private readonly storagePath: string) {}

	private writeDiagnostic(event: string, details: Record<string, unknown> = {}): void {
		try {
			const logPath = getHandwritingDiagnosticsPath(this.storagePath);
			mkdirSync(path.dirname(logPath), { recursive: true });
			appendFileSync(logPath, `${JSON.stringify({ timestamp: new Date().toISOString(), pid: process.pid, event, engine: 'ocr.space', ocrEngine: OCR_ENGINE, ...details })}\n`, 'utf8');
		} catch {
			// Diagnostics must never interrupt recognition.
		}
	}

	async recognize(dataUrl: string): Promise<HandwritingResult> {
		const attempt = ++this.attemptNumber;
		let stage = 'decode-image';
		this.writeDiagnostic('recognition.started', { attempt, payloadLength: dataUrl.length });
		try {
			const image = decodePngDataUrl(dataUrl);
			this.writeDiagnostic('image.decoded', { attempt, width: image.width, height: image.height });
			stage = 'validate-ink';
			assertHasInk(image);
			stage = 'ocr-space';
			const inferenceStartedAt = Date.now();
			this.writeDiagnostic('inference.started', { attempt, engine: 'ocr.space', ocrEngine: OCR_ENGINE });
			const result = await recognizeWithOcrSpace(dataUrl);
			this.writeDiagnostic('inference.completed', { attempt, durationMs: Date.now() - inferenceStartedAt });
			this.writeDiagnostic('recognition.completed', {
				attempt,
				confidence: result.confidence,
				characterCount: result.text.length,
			});
			return result;
		} catch (error) {
			this.writeDiagnostic('recognition.failed', {
				attempt,
				stage,
				error: error instanceof Error ? error.stack ?? error.message : String(error),
			});
			throw error;
		}
	}

	reset(): void {
		// No local model runtime to dispose.
	}
}

export const handwritingConfidenceThreshold = LOW_CONFIDENCE;

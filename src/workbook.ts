import ExcelJS from 'exceljs';
import type { VocabularyEntry } from './domain';

const HEADER_ALIASES: Record<keyof Pick<VocabularyEntry, 'japanese' | 'kana' | 'chinese'>, string[]> = {
	japanese: ['日语'],
	kana: ['假名'],
	chinese: ['中文意思', '中文含义', '中文'],
};

function cellText(cell: ExcelJS.Cell): string {
	return String(cell.text ?? cell.value ?? '').trim();
}

export async function parseVocabularyWorkbook(bytes: Uint8Array): Promise<VocabularyEntry[]> {
	const workbook = new ExcelJS.Workbook();
	try {
		const buffer = Buffer.from(bytes) as unknown as Parameters<typeof workbook.xlsx.load>[0];
		await workbook.xlsx.load(buffer);
	} catch {
		throw new Error('无法读取词库文件，请确认它是有效的 .xlsx 工作簿。');
	}

	const sheet = workbook.worksheets.find((worksheet) => worksheet.rowCount > 0);
	if (!sheet) {
		throw new Error('词库工作簿中没有可读取的数据。');
	}

	const headerRow = sheet.getRow(1);
	const columns = Object.fromEntries(
		(Object.keys(HEADER_ALIASES) as Array<keyof typeof HEADER_ALIASES>).map((field) => {
			const aliases = HEADER_ALIASES[field];
			let column = -1;
			for (let index = 1; index <= headerRow.cellCount; index++) {
				if (aliases.includes(cellText(headerRow.getCell(index)))) {
					column = index;
					break;
				}
			}
			return [field, column];
		}),
	) as Record<keyof typeof HEADER_ALIASES, number>;

	const missing = Object.entries(columns)
		.filter(([, column]) => column < 1)
		.map(([field]) => field === 'japanese' ? '日语' : field === 'kana' ? '假名' : '中文意思');
	if (missing.length > 0) {
		throw new Error(`词库缺少必需表头：${missing.join('、')}。需要「日语」「假名」「中文意思」三列。`);
	}

	const entries: VocabularyEntry[] = [];
	for (let rowNumber = 2; rowNumber <= sheet.rowCount; rowNumber++) {
		const row = sheet.getRow(rowNumber);
		const japanese = cellText(row.getCell(columns.japanese));
		const kana = cellText(row.getCell(columns.kana));
		const chinese = cellText(row.getCell(columns.chinese));
		if (!japanese && !kana && !chinese) {
			continue;
		}
		const missingFields = [!japanese && '日语', !kana && '假名', !chinese && '中文意思'].filter(Boolean);
		if (missingFields.length > 0) {
			throw new Error(`词库第 ${rowNumber} 行缺少：${missingFields.join('、')}。`);
		}
		entries.push({
			id: `row-${rowNumber}`,
			japanese,
			kana,
			chinese,
		});
	}

	if (entries.length === 0) {
		throw new Error('词库中没有有效词汇。');
	}
	return entries;
}
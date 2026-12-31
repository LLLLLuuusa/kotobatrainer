export function buildWebviewHtml(cspSource: string, nonce: string): string {
	return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
	<meta charset="UTF-8">
	<meta name="viewport" content="width=device-width, initial-scale=1.0">
	<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: ${cspSource}; style-src 'unsafe-inline' ${cspSource}; script-src 'nonce-${nonce}';">
	<title>KotobaTrainer</title>
	<style>
		:root { color-scheme: light dark; font-family: var(--vscode-font-family); font-size: 13px; color: var(--vscode-foreground); background: var(--vscode-sideBar-background); }
		* { box-sizing: border-box; }
		body { margin: 0; background: var(--vscode-sideBar-background); color: var(--vscode-foreground); }
		button, input, select, textarea { font: inherit; color: inherit; }
		main { padding: 12px; }
		header { padding: 10px 12px; border-bottom: 1px solid var(--vscode-panel-border); }
		h1 { margin: 0; font-size: 16px; font-weight: 600; }
		h2 { margin: 12px 0 4px; font-size: 18px; font-weight: 600; overflow-wrap: anywhere; }
		h3 { margin: 0 0 8px; font-size: 14px; }
		p { margin: 6px 0; line-height: 1.45; }
		button { min-height: 30px; padding: 5px 9px; border: 1px solid var(--vscode-button-border, transparent); border-radius: 2px; background: var(--vscode-button-background); color: var(--vscode-button-foreground); cursor: pointer; }
		button:hover { background: var(--vscode-button-hoverBackground); }
		button.secondary { background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); }
		button.secondary:hover { background: var(--vscode-button-secondaryHoverBackground); }
		button:disabled { opacity: .55; cursor: default; }
		label { display: block; margin: 10px 0 4px; color: var(--vscode-descriptionForeground); }
		input, select, textarea { width: 100%; min-height: 30px; padding: 6px 8px; border: 1px solid var(--vscode-input-border, var(--vscode-panel-border)); border-radius: 2px; background: var(--vscode-input-background); color: var(--vscode-input-foreground); }
		textarea { min-height: 112px; resize: vertical; }
		input:focus, select:focus, textarea:focus, button:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: 1px; }
		.section { padding: 12px 0; border-bottom: 1px solid var(--vscode-panel-border); }
		.row { display: flex; align-items: center; gap: 8px; }
		.row > * { flex: 1; }
		.row .fit { flex: 0 0 auto; }
		.muted { color: var(--vscode-descriptionForeground); }
		.error { color: var(--vscode-errorForeground); padding: 8px 0; }
		.success { color: var(--vscode-testing-iconPassed, var(--vscode-charts-green)); }
		.warning { color: var(--vscode-editorWarning-foreground); }
		.status { min-height: 20px; margin-top: 6px; color: var(--vscode-descriptionForeground); overflow-wrap: anywhere; }
		#canvas { display: block; width: 100%; height: 160px; margin: 10px 0; border: 1px solid var(--vscode-input-border, var(--vscode-panel-border)); border-radius: 2px; background: #fff; touch-action: none; cursor: crosshair; }
		.result-item { padding: 10px 0; border-bottom: 1px solid var(--vscode-panel-border); }
		.error-list { max-height: 360px; overflow: auto; margin-top: 6px; }
		.error-item { padding: 7px 0; border-bottom: 1px solid var(--vscode-panel-border); }
		.error-item strong { overflow-wrap: anywhere; }
		.error-meta { display: flex; justify-content: space-between; gap: 8px; color: var(--vscode-descriptionForeground); }
		.result-item.correct { border-left: 3px solid var(--vscode-testing-iconPassed, #4caf50); padding-left: 8px; }
		.result-item.partial { border-left: 3px solid var(--vscode-editorWarning-foreground, #d7ba7d); padding-left: 8px; }
		.result-item.incorrect { border-left: 3px solid var(--vscode-testing-iconFailed, #f14c4c); padding-left: 8px; }
		.verdict { font-weight: 600; }
		#overlay { position: fixed; z-index: 5; inset: 0; display: none; align-items: center; justify-content: center; text-align: center; padding: 20px; background: var(--vscode-sideBar-background); }
		#overlay.visible { display: flex; }
		#overlay button { margin-top: 12px; }
		.hidden { display: none !important; }
		@media (max-width: 360px) { main { padding: 9px; } .row.wrap { flex-wrap: wrap; } }
	</style>
</head>
<body>
	<header>
		<h1>KotobaTrainer</h1>
	</header>
	<main id="app" aria-live="polite"></main>
	<div id="overlay" role="dialog" aria-label="KotobaTrainer 已隐藏">
		<div class="muted">KotobaTrainer 已隐藏</div>
	</div>
	<script nonce="${nonce}">
		const vscode = acquireVsCodeApi();
		const app = document.getElementById('app');
		const overlay = document.getElementById('overlay');
		let state = { config: {}, vocabularyCount: 0, session: null, grades: null, currentIndex: 0, hidden: false, busy: '', error: '', notice: '' };
		let manualResponse = '';
		let countChoice = '5';
		let customCount = 5;
		let advancedOpen = null;
		let errorsOpen = false;
		function esc(value) { return String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]); }
		function send(type, payload) { vscode.postMessage(Object.assign({ type: type }, payload || {})); }
		function setHidden(value) { state.hidden = value; overlay.classList.toggle('visible', value); }
		function isKana(question) { return question.direction === 'kana-to-zh' || question.direction === 'ja-to-zh'; }
		function settled(question) { return Boolean(question.forgotten) || Boolean(question.answer && question.answer.trim()); }
		function answerCount() { return state.session ? state.session.questions.filter(settled).length : 0; }
		function promptText(question) { return isKana(question) ? question.vocabulary.kana + ' → 中文' : question.vocabulary.chinese + ' → 日语'; }
		function directionText(question) { return isKana(question) ? '假名 → 中文' : '中文 → 日语'; }
		function referenceText(question) {
			if (!isKana(question)) return question.vocabulary.japanese + '（' + question.vocabulary.kana + '）';
			const accepted = question.accepted && question.accepted.length ? question.accepted : [question.vocabulary];
			return accepted.map((item) => item.chinese + '（' + item.japanese + '）').join('；');
		}
		function practiceRange() {
			const range = (state.config && state.config.practiceRange) || {};
			return { mode: range.mode || 'all', start: range.start || 1, end: range.end || 20, latest: range.latest || 20 };
		}
		function rangeInfo() {
			const total = state.vocabularyCount;
			const range = practiceRange();
			let first = 1;
			let last = total;
			if (range.mode === 'latest') {
				first = Math.max(1, total - range.latest + 1);
			} else if (range.mode === 'range') {
				if (range.start > range.end) return { error: '起始序号不能大于结束序号。', size: 0 };
				if (range.start > total) return { error: '起始序号超出词库范围（共 ' + total + ' 个）。', size: 0 };
				first = range.start;
				last = Math.min(range.end, total);
			}
			const words = state.vocabularyWords || [];
			return { first: first, last: last, size: last - first + 1, firstWord: words[first - 1] || '', lastWord: words[last - 1] || '' };
		}
		function advancedPanel(info) {
			const range = practiceRange();
			const open = advancedOpen === null ? range.mode !== 'all' : advancedOpen;
			const max = state.vocabularyCount;
			const option = (value, label) => '<option value="' + value + '"' + (range.mode === value ? ' selected' : '') + '>' + label + '</option>';
			let fields = '';
			if (range.mode === 'latest') {
				fields = '<label for="range-latest">最近新增的单词数（词库末尾）</label><input id="range-latest" type="number" min="1" max="' + max + '" value="' + range.latest + '">';
			} else if (range.mode === 'range') {
				fields = '<div class="row"><div><label for="range-start">起始序号</label><input id="range-start" type="number" min="1" max="' + max + '" value="' + range.start + '"></div><div><label for="range-end">结束序号</label><input id="range-end" type="number" min="1" max="' + max + '" value="' + range.end + '"></div></div>';
			}
			const summary = info.error
				? '<p class="error">' + esc(info.error) + '</p>'
				: '<p class="muted">出题范围：第 ' + info.first + '–' + info.last + ' 个，共 ' + info.size + ' 个单词（' + esc(info.firstWord) + ' … ' + esc(info.lastWord) + '）</p>';
			return '<details id="advanced-settings"' + (open ? ' open' : '') + ' style="margin-top:10px"><summary>高级设置：出题范围</summary>' +
				'<label for="range-mode">范围方式</label><select id="range-mode">' + option('all', '全部单词') + option('latest', '最近新增的 N 个') + option('range', '按序号区间') + option('weighted', '按权重出题') + '</select>' +
				fields + summary + (range.mode === 'weighted' ? '' : '<p class="muted">序号即单词在词库中的顺序（表头下第一行为 1）。</p>') + '</details>';
		}
		function errorPanel() {
			const items = state.errorStats || [];
			const rows = items.map((item) => '<div class="error-item"><strong>' + esc(item.japanese) + '</strong> <span class="muted">' + esc(item.kana) + ' · ' + esc(item.chinese) + '</span>' +
				'<div class="error-meta"><span>' + (item.direction === 'zh-to-ja' ? '中文 → 日语' : '假名 → 中文') + '</span><span>错误 ' + item.wrong + ' / ' + item.attempts + ' · ' + Math.round(item.rate * 100) + '%' + (item.partial ? ' · 部分正确 ' + item.partial : '') + '</span></div></div>').join('');
			return '<details id="error-review"' + (errorsOpen ? ' open' : '') + ' style="margin-top:10px"><summary>错误率较高的词汇（' + items.length + '）</summary>' +
				(items.length ? '<div class="error-list">' + rows + '</div>' : '<p class="muted">还没有答错的记录。</p>') + '</details>';
		}
		function setupPanel() {
			if (!state.vocabularyCount) return '<section class="section"><p class="muted">请先选择有效的 .xlsx 词库</p></section>';
			const info = rangeInfo();
			const size = info.size;
			const preset = (value) => '<option value="' + value + '"' + (countChoice === String(value) ? ' selected' : '') + (value > size ? ' disabled' : '') + '>' + value + ' 题</option>';
			const choice = (value, label) => '<option value="' + value + '"' + (countChoice === value ? ' selected' : '') + '>' + label + '</option>';
			return '<section class="section"><p class="muted">词库已载入 ' + state.vocabularyCount + ' 条</p>' +
				advancedPanel(info) +
				'<label for="question-count">题目数量</label><select id="question-count">' + preset(5) + preset(10) + preset(20) + choice('all', '范围内全部（' + size + ' 题）') + choice('custom', '自定义') + '</select>' +
				'<input id="custom-count" class="' + (countChoice === 'custom' ? '' : 'hidden') + '" type="number" min="1" max="' + size + '" value="' + customCount + '" aria-label="自定义题目数量">' +
				'<button id="start-session" style="margin-top:10px;width:100%" ' + (size < 1 ? 'disabled' : '') + '>开始练习</button>' +
				errorPanel() + '</section>';
		}
		function questionCount() {
			const size = rangeInfo().size;
			if (countChoice === 'all') return size;
			if (countChoice === 'custom') return Number(customCount);
			return Math.min(Number(countChoice), size);
		}
		function skippedIndexes() {
			if (!state.session) return [];
			return state.session.questions.map((question, index) => (question.forgotten && !(question.answer && question.answer.trim()) ? index : -1)).filter((index) => index >= 0);
		}
		function nextSkippedIndex() {
			const skipped = skippedIndexes().filter((index) => index !== state.currentIndex);
			if (!skipped.length) return -1;
			const after = skipped.find((index) => index > state.currentIndex);
			return after === undefined ? skipped[0] : after;
		}
		function questionPanel() {
			const session = state.session;
			const question = session.questions[state.currentIndex];
			if (!question) return '';
			const total = session.questions.length;
			let input = '';
			if (question.direction === 'zh-to-ja') {
				input = '<p class="muted">在画板上手写日语</p><canvas id="canvas" width="900" height="240" aria-label="日语手写画板"></canvas>' +
					'<div class="row"><button class="secondary" id="clear-canvas">清空画板</button><button id="recognize-answer" ' + (state.busy ? 'disabled' : '') + '>识别并提交</button></div>' +
					'<label for="japanese-answer">日语答案（可修改）</label><input id="japanese-answer" value="' + esc(question.forgotten ? '' : question.answer) + '" autocomplete="off" placeholder="识别后可修改，也可直接输入">' +
					'<div class="row" style="margin-top:8px"><button id="save-japanese-answer" ' + (state.busy ? 'disabled' : '') + '>保存日语答案</button><button class="secondary" id="forget-answer" ' + (state.busy ? 'disabled' : '') + '>跳过</button></div>';
			} else {
				input = '<label for="chinese-answer">中文含义</label><input id="chinese-answer" value="' + esc(question.forgotten ? '' : question.answer) + '" autocomplete="off" placeholder="输入中文答案">' +
					'<div class="row" style="margin-top:8px"><button id="save-answer">保存本题</button><button class="secondary" id="forget-answer">跳过</button></div>';
			}
			const savedNote = question.forgotten ? '<p class="warning">本题已跳过</p>' : (question.answer ? '<p class="success">本题已保存</p>' : '<p class="muted">已完成 ' + answerCount() + ' / ' + total + ' 题</p>');
			return '<section class="section"><div class="row"><span>第 ' + (state.currentIndex + 1) + ' / ' + total + ' 题</span><span class="muted" style="text-align:right">' + directionText(question) + '</span></div>' +
				'<h2>' + esc(promptText(question)) + '</h2>' + input + '<div class="status" id="ocr-status">' + (state.busy || '') + '</div>' +
				savedNote +
				'<div class="row wrap" style="margin-top:12px"><button class="secondary" id="previous-question" ' + (state.currentIndex === 0 ? 'disabled' : '') + '>上一题</button><button class="secondary" id="next-question" ' + (state.currentIndex >= total - 1 ? 'disabled' : '') + '>下一题</button></div>' +
				skippedJumpButton(total) + '</section>';
		}
		function skippedJumpButton(total) {
			const target = nextSkippedIndex();
			const atEnd = state.currentIndex >= total - 1 || answerCount() === total;
			if (target < 0 || !atEnd) return '';
			const remaining = skippedIndexes().length;
			return '<button id="jump-skipped" style="margin-top:8px;width:100%">跳到跳过的题：第 ' + (target + 1) + ' 题（共 ' + remaining + ' 道跳过）</button>';
		}
		function gradingPanel() {
			if (!state.session || answerCount() !== state.session.questions.length || state.grades) return '';
			return '<section class="section"><h3>提交阅卷</h3><div class="row wrap"><button id="copy-prompt" class="secondary">复制阅卷提示词</button><button id="auto-grade" ' + (state.busy ? 'disabled' : '') + '>AI 自动阅卷</button></div>' +
				'<label for="manual-result">粘贴 AI 返回结果</label><textarea id="manual-result" placeholder="粘贴包含 session_id 和 results 的 JSON">' + esc(manualResponse) + '</textarea><button id="submit-grade" style="margin-top:8px;width:100%">阅卷</button></section>';
		}
		function resultsPanel() {
			if (!state.session || !state.grades) return '';
			const count = { correct: 0, partial: 0, incorrect: 0 };
			const byId = new Map(state.grades.map((grade) => [grade.id, grade]));
			state.session.questions.forEach((question) => { const grade = byId.get(question.id); if (grade) count[grade.result === 1 ? 'correct' : grade.result === 2 ? 'partial' : 'incorrect']++; });
			const summary = '<section class="section"><h3>本次练习：' + state.session.questions.length + ' 题</h3><p><span class="success">正确 ' + count.correct + '</span>　<span class="warning">部分正确 ' + count.partial + '</span>　<span style="color:var(--vscode-testing-iconFailed)">错误 ' + count.incorrect + '</span></p><button id="new-session" class="secondary">再练一组</button></section>';
			const items = state.session.questions.map((question, index) => {
				const grade = byId.get(question.id);
				if (!grade) return '';
				const verdict = grade.result === 1 ? '正确' : grade.result === 2 ? '部分正确' : '错误';
				const className = grade.result === 1 ? 'correct' : grade.result === 2 ? 'partial' : 'incorrect';
				const userAnswer = question.forgotten ? '跳过' : question.answer;
				return '<article class="result-item ' + className + '"><p class="muted">第 ' + (index + 1) + ' 题 · ' + directionText(question) + '</p><p><strong>题目：</strong>' + esc(promptText(question)) + '</p><p><strong>你的答案：</strong>' + esc(userAnswer) + '</p><p><strong>参考答案：</strong>' + esc(referenceText(question)) + '</p><p class="verdict">' + verdict + '</p><p><strong>' + (question.forgotten ? '说明' : 'AI 说明') + '：</strong>' + esc(grade.reason) + '</p></article>';
			}).join('');
			return summary + '<section class="section"><h3>逐题结果</h3>' + items + '</section>';
		}
		function render() {
			setHidden(Boolean(state.hidden));
			let content = '';
			if (state.error) content += '<p class="error" role="alert">' + esc(state.error) + '</p>';
			if (state.notice) content += '<p class="success" role="status">' + esc(state.notice) + '</p>';
			content += setupPanel();
			if (state.session && !state.grades) content += questionPanel() + gradingPanel();
			if (state.grades) content += resultsPanel();
			app.innerHTML = content;
			wireControls();
		}
		function setupCanvas(question) {
			const canvas = document.getElementById('canvas');
			if (!canvas) return;
			const context = canvas.getContext('2d');
			context.fillStyle = '#fff'; context.fillRect(0, 0, canvas.width, canvas.height);
			let hasInk = false;
			if (question.handwritingImage) {
				const image = new Image();
				image.onload = () => context.drawImage(image, 0, 0, canvas.width, canvas.height);
				image.src = question.handwritingImage;
				hasInk = true;
			}
			let drawing = false;
			function point(event) { const bounds = canvas.getBoundingClientRect(); return { x: (event.clientX - bounds.left) * canvas.width / bounds.width, y: (event.clientY - bounds.top) * canvas.height / bounds.height }; }
			canvas.addEventListener('pointerdown', (event) => { drawing = true; hasInk = true; canvas.setPointerCapture(event.pointerId); const p = point(event); context.beginPath(); context.moveTo(p.x, p.y); });
			canvas.addEventListener('pointermove', (event) => { if (!drawing) return; const p = point(event); context.strokeStyle = '#171717'; context.lineWidth = 8; context.lineCap = 'round'; context.lineJoin = 'round'; context.lineTo(p.x, p.y); context.stroke(); });
			canvas.addEventListener('pointerup', () => { drawing = false; });
			canvas.addEventListener('pointercancel', () => { drawing = false; });
			const clear = document.getElementById('clear-canvas');
			if (clear) clear.addEventListener('click', () => { context.fillStyle = '#fff'; context.fillRect(0, 0, canvas.width, canvas.height); hasInk = false; });
			const recognize = document.getElementById('recognize-answer');
			if (recognize) recognize.addEventListener('click', () => { if (!hasInk) { setStatus('请先在画板上手写答案。'); return; } send('recognize', { questionId: question.id, image: canvas.toDataURL('image/png') }); });
		}
		function setStatus(message) { const target = document.getElementById('ocr-status'); if (target) target.textContent = message; }
		function wireControls() {
			const countSelect = document.getElementById('question-count');
			if (countSelect) countSelect.addEventListener('change', () => { countChoice = countSelect.value; document.getElementById('custom-count').classList.toggle('hidden', countChoice !== 'custom'); });
			const customInput = document.getElementById('custom-count');
			if (customInput) customInput.addEventListener('input', () => { customCount = customInput.value; });
			const start = document.getElementById('start-session');
			if (start) start.addEventListener('click', () => send('startSession', { count: questionCount(), range: practiceRange() }));
			const advanced = document.getElementById('advanced-settings');
			if (advanced) advanced.addEventListener('toggle', () => { advancedOpen = advanced.open; });
			const errorReview = document.getElementById('error-review');
			if (errorReview) errorReview.addEventListener('toggle', () => { errorsOpen = errorReview.open; });
			const rangeMode = document.getElementById('range-mode');
			if (rangeMode) rangeMode.addEventListener('change', () => send('saveRange', { range: { mode: rangeMode.value } }));
			[['range-latest', 'latest'], ['range-start', 'start'], ['range-end', 'end']].forEach(([id, key]) => {
				const input = document.getElementById(id);
				if (input) input.addEventListener('change', () => send('saveRange', { range: { [key]: Number(input.value) } }));
			});
			const jumpSkipped = document.getElementById('jump-skipped');
			if (jumpSkipped) jumpSkipped.addEventListener('click', () => send('setQuestion', { index: nextSkippedIndex() }));
			const configForm = document.getElementById('config-form');
			if (configForm) configForm.addEventListener('submit', (event) => { event.preventDefault(); const form = new FormData(configForm); send('saveConfig', { config: { agentName: form.get('agentName'), baseUrl: form.get('baseUrl'), model: form.get('model'), apiKey: form.get('apiKey') } }); });
			['choose-vocabulary', 'choose-first-vocabulary'].forEach((id) => { const button = document.getElementById(id); if (button) button.addEventListener('click', () => send('chooseVocabulary')); });
			const question = state.session && state.session.questions[state.currentIndex];
			if (question && question.direction === 'zh-to-ja' && !state.grades) setupCanvas(question);
			const saveAnswer = document.getElementById('save-answer');
			if (saveAnswer) saveAnswer.addEventListener('click', () => send('saveAnswer', { questionId: question.id, answer: document.getElementById('chinese-answer').value }));
			const saveJapaneseAnswer = document.getElementById('save-japanese-answer');
			if (saveJapaneseAnswer) saveJapaneseAnswer.addEventListener('click', () => send('saveJapaneseAnswer', { questionId: question.id, answer: document.getElementById('japanese-answer').value }));
			const forgetAnswer = document.getElementById('forget-answer');
			if (forgetAnswer) forgetAnswer.addEventListener('click', () => send('forget', { questionId: question.id }));
			const previous = document.getElementById('previous-question');
			if (previous) previous.addEventListener('click', () => send('setQuestion', { index: state.currentIndex - 1 }));
			const next = document.getElementById('next-question');
			if (next) next.addEventListener('click', () => send('setQuestion', { index: state.currentIndex + 1 }));
			const copy = document.getElementById('copy-prompt');
			if (copy) copy.addEventListener('click', () => send('copyPrompt'));
			const auto = document.getElementById('auto-grade');
			if (auto) auto.addEventListener('click', () => send('autoGrade'));
			const submit = document.getElementById('submit-grade');
			if (submit) submit.addEventListener('click', () => send('manualGrade', { response: document.getElementById('manual-result').value }));
			const manualResult = document.getElementById('manual-result');
			if (manualResult) manualResult.addEventListener('input', () => { manualResponse = manualResult.value; });
			const newSession = document.getElementById('new-session');
			if (newSession) newSession.addEventListener('click', () => send('newSession'));
		}
		document.addEventListener('keydown', (event) => { if (event.key.toLowerCase() === 'q' && !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)) { event.preventDefault(); send('toggleHidden'); } });
		window.addEventListener('message', (event) => { const message = event.data; if (message.type === 'state') { state = Object.assign(state, message.state); render(); } else if (message.type === 'ocrStatus') { state.busy = message.busy || ''; setStatus(message.status || ''); const button = document.getElementById('recognize-answer'); if (button) button.disabled = Boolean(state.busy); } });
		send('ready');
	</script>
</body>
</html>`;
}
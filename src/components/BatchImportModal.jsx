import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Search, Trash2 } from 'lucide-react';
import EntryDialog from './EntryDialog';
import { cardError, completeBatchCard, parseBatch, lookupBatchCard, localSuggestion, fillMissing, meaningParts, reviewBatchCard, wordKey } from '../utils/cardEntry';
import { getBatchDraft, saveBatchDraft, clearBatchDraft, getBatchHistory, saveBatchHistory } from '../utils/storage';
import { getTodayDateString } from '../utils/srs';

const duplicateMessage = 'Trùng với dòng phía trên.';
const groupLabels = { ready: 'Lưu được', missing: 'Thiếu nội dung', review: 'Cần đối chiếu', duplicate: 'Dòng trùng' };
const sample = '- practical : thiết thực, thực tế\n- portable : dễ mang theo';
const labels = { word: 'Từ tiếng Anh', meaning: 'Nghĩa tiếng Việt', example: 'Câu ví dụ tiếng Anh', exampleTranslation: 'Bản dịch câu ví dụ' };
export default function BatchImportModal({ isOpen, onClose, onBatchSave, existingWords = [], decks = [] }) {
  const [text, setText] = useState(() => getBatchDraft() || '');
  const [rows, setRows] = useState(() => parseBatch(text));
  const [progress, setProgress] = useState('');
  const [error, setError] = useState('');
  const [reviewConfirmed, setReviewConfirmed] = useState(false);
  const [destination, setDestination] = useState('personal');
  const [deckId, setDeckId] = useState('');
  const [filter, setFilter] = useState('all');
  const [savedMessage, setSavedMessage] = useState('');
  const rowsRef = useRef(rows);
  const [deckTitle, setDeckTitle] = useState('');
  const [tag, setTag] = useState('Nạp hàng ngày');
  const [date, setDate] = useState(getTodayDateString);
  const [history] = useState(getBatchHistory);
  const request = useRef(null);
  const autoLookup = useRef(null);
  const resumeLookup = useRef(null);
  useEffect(() => () => {
    request.current?.abort();
    clearTimeout(autoLookup.current);
  }, []);
  const known = useMemo(() => new Map(existingWords.map(item => [wordKey(item.word), item])), [existingWords]);
  const problems = useMemo(() => {
    const seen = new Set();
    return rows.map(row => {
      const key = wordKey(row.word);
      const saved = known.get(key);
      const issue = seen.has(key) ? duplicateMessage
        : cardError(completeBatchCard(saved, row));
      seen.add(key);
      return issue;
    });
  }, [rows, known]);
  const reviews = useMemo(() => rows.map(reviewBatchCard), [rows]);
  const needsReview = reviews.map((review, index) => {
    const saved = known.get(wordKey(rows[index].word));
    return (!saved || cardError(saved)) && Boolean(review.different || review.spellings.length || review.viSpelling);
  });
  const groups = rows.map((row, index) => {
    if (problems[index] === duplicateMessage) return 'duplicate';
    if (problems[index]) return 'missing';
    if (needsReview[index] && !reviewConfirmed && !row.reviewAccepted) return 'review';
    return 'ready';
  });
  const counts = { ready: 0, missing: 0, review: 0, duplicate: 0 };
  groups.forEach(group => counts[group]++);
  const ready = counts.ready;
  const canConfirmReview = counts.review > 0 || reviewConfirmed;
  const validDestination = destination === 'new' ? Boolean(deckTitle.trim())
    : destination === 'existing' ? decks.some(deck => deck.id === deckId) : true;
  const needsLookup = (row, automatic) => {
    const existing = known.get(wordKey(row.word));
    if ((existing && !cardError(existing)) || (automatic && row.reference) || !/[a-z]/i.test(row.word)) return false;
    const review = reviewBatchCard(row);
    return automatic && review.spellings.length ? false
      : Boolean(cardError(row) || (!review.known && !row.reference));
  };
  const stopLookup = () => {
    clearTimeout(autoLookup.current);
    request.current?.abort();
    request.current = null;
    setProgress('');
  };
  const updateText = value => {
    stopLookup();
    const parsed = parseBatch(value);
    rowsRef.current = parsed;
    setText(value);
    setRows(parsed);
    saveBatchDraft(value);
    setError('');
    setSavedMessage('');
    setReviewConfirmed(false);
    if (parsed.some(row => needsLookup(row, true))) {
      autoLookup.current = setTimeout(() => lookup(parsed, true), 900);
    }
  };
  const updateRows = (next, refreshInput = true) => {
    const serialized = next.map(row => [...Object.keys(labels), 'partOfSpeech', 'pronunciation']
      .map(key => (row[key] || '').replace(/[\r\n\t]+/g, ' ')).join('\t')).join('\n');
    rowsRef.current = next;
    setRows(next);
    if (refreshInput) setText(serialized);
    saveBatchDraft(serialized);
  };
  const patchRow = (index, update) => {
    setReviewConfirmed(false);
    const target = rows[index];
    updateRows(rowsRef.current.map(item => item === target ? { ...update(item), reviewAccepted: false } : item));
  };
  const acceptReview = index => {
    const target = rows[index];
    updateRows(rowsRef.current.map(row => row === target ? { ...row, reviewAccepted: true } : row), false);
  };
  const replaceWord = (row, word) => fillMissing({
    word, meaning: row.meaning, originalWord: row.originalWord || row.word, example: '', exampleTranslation: ''
  }, localSuggestion(word));
  const applyMeaning = (index, meaning, append) => patchRow(index, row => {
    const existing = new Set(meaningParts(row.meaning));
    const extra = meaning.split(/[,;/]/).map(part => part.trim()).filter(part => !existing.has(wordKey(part)));
    const value = append ? [row.meaning.trim(), extra.join(', ')].filter(Boolean).join('; ') : meaning;
    return { ...row, meaning: value };
  });
  const lookup = async (source = rowsRef.current, automatic = false) => {
    stopLookup();
    setError('');
    const pending = source.filter(row => needsLookup(row, automatic));
    if (!pending.length) return;
    const controller = new AbortController();
    request.current = controller;
    let next = 0;
    let finished = 0;
    const showProgress = () => setProgress(`Đang tra từ điển · đã xử lý ${finished}/${pending.length} thẻ`);
    const processRows = async () => {
      while (!controller.signal.aborted && next < pending.length) {
        const row = pending[next++];
        try {
          const enriched = await lookupBatchCard(row, controller.signal);
          if (controller.signal.aborted) return;
          if (rowsRef.current.includes(row)) {
            updateRows(rowsRef.current.map(item => item === row ? enriched : item), false);
          }
        } catch {
          if (!controller.signal.aborted) setError('Một số từ chưa tra được. Bạn có thể thử lại hoặc tự sửa.');
        }
        if (!controller.signal.aborted) {
          finished++;
          showProgress();
        }
      }
    };
    showProgress();
    await Promise.all(Array.from({ length: Math.min(6, pending.length) }, processRows));
    if (request.current === controller) {
      request.current = null;
      setProgress('');
    }
  };
  resumeLookup.current = lookup;
  useEffect(() => {
    if (isOpen && rowsRef.current.length) {
      autoLookup.current = setTimeout(() => resumeLookup.current(rowsRef.current, true), 900);
    }
  }, [isOpen]);

  const applySuggestedMeanings = () => {
    const replacements = new Map(rows.flatMap((row, index) => {
      const review = reviews[index];
      const suggestion = !review.spellings.length && (review.viSpelling || (review.different && review.senses[0]?.meaning));
      return groups[index] === 'review' && suggestion ? [[row, suggestion]] : [];
    }));
    updateRows(rowsRef.current.map(row => replacements.has(row)
      ? { ...row, originalMeaning: row.originalMeaning || row.meaning, meaning: replacements.get(row) } : row));
    setReviewConfirmed(false);
  };
  const save = study => {
    if (!ready || !validDestination) return;
    const selected = new Set(rows.filter((_, index) => groups[index] === 'ready'));
    const words = [...selected].map(({ originalWord, originalMeaning, reference, reviewAccepted, ...row }) => ({
      ...row, addedDate: date || getTodayDateString(), tags: [tag.trim() || 'Nạp hàng ngày']
    }));
    try {
      const target = destination === 'existing' ? { id: deckId } : destination === 'new' ? { title: deckTitle.trim() } : null;
      const savedDeckId = onBatchSave(words, study ? 'study' : null, target);
      if (destination === 'new' && savedDeckId) {
        setDestination('existing');
        setDeckId(savedDeckId);
      }
      saveBatchHistory(words.map(word => Object.keys(labels).map(key => word[key] || '').join('\t')).join('\n'), words);
      const remaining = rowsRef.current.filter(row => !selected.has(row));
      if (remaining.length) {
        updateRows(remaining);
        setSavedMessage(`Đã lưu ${words.length} thẻ. Còn ${remaining.length} thẻ trong bản nháp.`);
      }
      if (study || !remaining.length) {
        stopLookup();
        if (!remaining.length) clearBatchDraft();
        onClose();
      }
    } catch (err) { setError(err.message || 'Chưa lưu được danh sách. Hãy thử lại.'); }
  };
  if (!isOpen) return null;
  return <EntryDialog title="Nhập nhiều thẻ từ" onClose={onClose} wide>
    <div className="entry-body batch-import"><fieldset>
      <label>Danh sách từ<textarea autoFocus rows={4} value={text} onChange={event => updateText(event.target.value)} placeholder={sample}/></label>
      <p className="entry-hint">Dán mỗi dòng một từ tiếng Anh hoặc theo mẫu từ : nghĩa. Ứng dụng tự tra nghĩa và ví dụ song ngữ. Mở từng thẻ để xem gợi ý.</p>
      {history?.length > 0 && <label>Lần nhập trước<select defaultValue="" onChange={e => { if (e.target.value) updateText(history.find(item => item.id === e.target.value).text); e.target.value = ''; }}><option value="">Chọn danh sách đã lưu</option>
        {history.map(item => <option key={item.id} value={item.id}>{item.dateStr} · {item.count} từ</option>)}</select></label>}
      {rows.length > 0 && <>
        <label>Lưu vào<select value={destination} onChange={e => setDestination(e.target.value)}>
          <option value="personal">Bộ của tôi</option>
          <option value="existing" disabled={!decks.length}>Bộ học riêng có sẵn</option>
          <option value="new">Tạo bộ học riêng mới</option>
        </select></label>
        {destination === 'existing' && <label>Chọn bộ học<select value={deckId} onChange={e => setDeckId(e.target.value)}>
          <option value="">Chọn một bộ</option>{decks.map(deck => <option key={deck.id} value={deck.id}>{deck.title}</option>)}
        </select></label>}
        {destination === 'new' && <label>Tên bộ học mới<input maxLength={80} value={deckTitle} onChange={e => setDeckTitle(e.target.value)}/></label>}
        {destination !== 'personal' && <p className="entry-hint">Từ mới cũng xuất hiện trong Bộ của tôi.</p>}
        <div className="entry-actions"><strong>{rows.length} thẻ đã nhập</strong>
        {rows.some(item => needsLookup(item, false)) && <button type="button" disabled={!!progress} className="entry-secondary" onClick={() => lookup()}><Search size={16}/>Tra từ điển</button>}
        {progress && <button type="button" className="entry-secondary" onClick={stopLookup}>Dừng tra cứu</button>}</div>
        {progress && <p role="status" className="entry-status">{progress}. Bạn có thể lưu các thẻ đã sẵn sàng.</p>}
        <div className="entry-actions batch-groups" role="group" aria-label="Lọc thẻ theo trạng thái">
          <button type="button" aria-pressed={filter === 'all'} onClick={() => setFilter('all')}>Tất cả</button>
          {Object.entries(groupLabels).map(([group, label]) => <button key={group} type="button" data-group={group}
            aria-pressed={filter === group} onClick={() => setFilter(group)}>{label} <strong>{counts[group]}</strong></button>)}
        </div>
        {(filter === 'all' || filter === 'review') && groups.some((group, i) => group === 'review' &&
          !reviews[i].spellings.length && (reviews[i].different || reviews[i].viSpelling)) &&
          <button type="button" className="entry-secondary" onClick={applySuggestedMeanings}>Dùng nghĩa gợi ý cho các dòng lệch nghĩa</button>}
        {filter !== 'all' && counts[filter] === 0 && <p className="entry-hint">Nhóm này hiện không có thẻ.</p>}
        <div className="entry-preview batch-preview">{rows.map((row, index) => {
          if (filter !== 'all' && filter !== groups[index]) return null;
          const review = reviews[index];
          const existing = known.get(wordKey(row.word));
          const saved = Boolean(existing && !cardError(existing));
          const note = needsReview[index] && groups[index] === 'ready' ? 'Đã đối chiếu'
            : review.spellings.length ? 'Kiểm tra chính tả' : review.different || review.viSpelling
            ? 'Đối chiếu nghĩa' : row.originalWord || row.originalMeaning ? 'Đã gợi ý sửa'
            : !review.senses.length ? 'Chưa có nghĩa đối chiếu' : '';
          const entered = new Set(meaningParts(row.meaning));
          return <details className="entry-row" key={index}>
            <summary><span>{index + 1}. {row.word || '(Chưa có từ)'}</span>
              <small className={groups[index] !== 'ready' ? 'entry-error' : ''}>
                {saved && !problems[index] ? 'Dùng thẻ đã lưu' : [problems[index], note].filter(Boolean).join(' · ') || 'Đủ nội dung'}
              </small></summary>
            <div className="entry-details">
              {Object.entries(labels).map(([field, label]) => <label key={field}>{label}<input readOnly={saved} value={(saved ? existing[field] : row[field]) || ''}
                onChange={e => patchRow(index, item => field === 'word' ? replaceWord(item, e.target.value)
                  : { ...item, [field]: e.target.value })}/></label>)}
              {!saved && <div className="entry-review">
                {row.originalWord && <p>Đã sửa từ bạn nhập: <b>{row.originalWord}</b>.</p>}
                {row.originalMeaning && <p>Nghĩa ban đầu: <b>{row.originalMeaning}</b>.</p>}
                {!!review.spellings.length && <div className="entry-actions"><span>Có phải bạn muốn viết</span>
                  {review.spellings.map(word => <button type="button" key={word} className="entry-secondary"
                    onClick={() => patchRow(index, item => replaceWord(item, word))}>{word}</button>)}</div>}
                {review.viSpelling && <button type="button" className="entry-secondary"
                  onClick={() => applyMeaning(index, review.viSpelling, false)}>Sửa nghĩa thành “{review.viSpelling}”</button>}
                {review.different && <p>Nghĩa đã nhập khác mục tham khảo. Hãy đối chiếu theo ngữ cảnh.</p>}
                {!!review.senses.length && <><strong>Nghĩa tham khảo</strong><ul>{review.senses.map(({ type, meaning }) => {
                  const hasMeaning = meaningParts(meaning).every(part => entered.has(part));
                  return <li key={meaning}><span>{type && <b>{type} · </b>}{meaning}</span>
                    {!hasMeaning && <div className="entry-actions">
                      <button type="button" className="entry-secondary" onClick={() => applyMeaning(index, meaning, false)}>Dùng nghĩa này</button>
                      <button type="button" className="entry-secondary" onClick={() => applyMeaning(index, meaning, true)}>Thêm nghĩa</button>
                    </div>}</li>;
                })}</ul><p className="entry-hint">Đối chiếu câu ví dụ với nghĩa bạn chọn. Mỗi câu chỉ minh họa một cách dùng.</p></>}
                {!review.senses.length && <p>Chưa có nghĩa tham khảo. Hãy kiểm tra nội dung trước khi lưu.</p>}
              </div>}
              {groups[index] === 'review' && <button type="button" className="entry-secondary" onClick={() => acceptReview(index)}>Giữ nội dung dòng này</button>}
              <button type="button" className="entry-secondary" onClick={() => updateRows(rowsRef.current.filter(item => item !== row))}><Trash2 size={15}/>Bỏ dòng này</button>
            </div>
          </details>;
        })}</div>
        {canConfirmReview && <label className="entry-confirm"><input type="checkbox" checked={reviewConfirmed}
          onChange={e => setReviewConfirmed(e.target.checked)}/>Tôi đã kiểm tra và muốn giữ nguyên toàn bộ nhóm Cần đối chiếu.</label>}
        <div className="entry-split"><label>Nhãn chung<input value={tag} onChange={e => setTag(e.target.value)}/></label><label>Ngày thêm<input type="date" value={date} onChange={e => setDate(e.target.value)}/></label></div>
      </>}
    </fieldset>
    {savedMessage && <p className="entry-status" role="status">{savedMessage}</p>}
    {error && <p role="alert" className="entry-error">{error}</p>}</div>
    <footer className="entry-footer">
      {!!rows.length && !!(rows.length - ready) && <p className="entry-hint">Sau khi lưu, {rows.length - ready} thẻ còn lại sẽ ở bản nháp.</p>}
      <button className="entry-secondary" onClick={() => save(false)} disabled={!ready || !validDestination}>{ready ? `Lưu ${ready} thẻ` : 'Lưu thẻ'}</button>
      <button className="entry-primary" disabled={!ready || !validDestination} onClick={() => save(true)}>Lưu và học ngay</button>
    </footer>
  </EntryDialog>;
}

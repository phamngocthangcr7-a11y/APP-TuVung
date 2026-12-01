import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Simulate } from 'react-dom/test-utils';
import WordModal from './WordModal';
import BatchImportModal from './BatchImportModal';
import App from '../App';
import { getBatchDraft, getCustomWords, readStudyDecks } from '../utils/storage';

let host, root;
beforeEach(() => {
  global.IS_REACT_ACT_ENVIRONMENT = true;
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  localStorage.clear();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

const setValue = (field, value) => act(() => Simulate.change(field, { target: { value } }));
const choosePersonal = () => setValue(host.querySelector('select option[value=personal]').parentElement, 'personal');
const button = text => [...host.querySelectorAll('button')].find(element => element.textContent === text);

test('private deck imports write only to the selected deck', () => {
  act(() => root.render(<App/>));
  const personal = getCustomWords();
  const paste = text => {
    act(() => Simulate.click(button('Nhập nhiều từ')));
    setValue(host.querySelector('textarea'), text);
    return host.querySelector('option[value=personal]').parentElement;
  };
  setValue(paste('practical: thiết thực'), 'new');
  setValue(host.querySelector('input[maxlength="80"]'), 'Bài một');
  act(() => Simulate.click(button('Lưu 1 thẻ')));
  const [deck] = readStudyDecks();
  setValue(paste('synthetic: nhân tạo'), 'existing');
  setValue([...host.querySelectorAll('select')].find(select => [...select.options].some(option => option.value === deck.id)), deck.id);
  act(() => Simulate.click(button('Lưu 1 thẻ')));
  expect(readStudyDecks()[0].words.map(card => card.word)).toEqual(['practical', 'synthetic']);
  expect(getCustomWords()).toEqual(personal);
});

test('fills and saves a reviewed single card without an external lookup', async () => {
  const save = jest.fn();
  act(() => root.render(<WordModal isOpen onClose={() => {}} onSave={save}/>));
  setValue(host.querySelector('input'), 'abandon');
  await act(async () => { Simulate.click(button('Tra cứu và điền gợi ý')); });
  act(() => Simulate.submit(host.querySelector('form')));
  expect(save.mock.calls[0][0]).toMatchObject({ word: 'abandon', partOfSpeech: 'verb' });
  expect(save.mock.calls[0][0].exampleTranslation).toMatch(/công ty/i);
});

test('keeps incomplete batch entries editable and imports reviewed entries together', () => {
  const save = jest.fn();
  act(() => root.render(<BatchImportModal isOpen onClose={() => {}} onBatchSave={save} existingWords={[{ word: 'existing' }]}/>));
  const paste = host.querySelector('textarea');
  setValue(paste, 'existing\nabandon');
  choosePersonal();
  expect(button('Lưu 1 thẻ').disabled).toBe(false);
  act(() => Simulate.click(button('Lưu 1 thẻ')));
  expect(save.mock.calls[0][0].map(word => word.word)).toEqual(['abandon']);
  expect(getBatchDraft()).toMatch(/^existing/);
  setValue(paste, 'abandon\nnew-word | từ mới | One new word. | Một từ mới.');
  expect(button('Lưu và học ngay').disabled).toBe(false);
  act(() => Simulate.click(button('Lưu và học ngay')));
  expect(save.mock.calls[1][0]).toHaveLength(2);
  expect(save.mock.calls[1][1]).toBe('study');
});


test('offers alternate senses and saves the chosen addition with the original', () => {
  const save = jest.fn();
  act(() => root.render(<BatchImportModal isOpen onClose={() => {}} onBatchSave={save}/>));
  setValue(host.querySelector('textarea'), 'produce: tạo ra');
  choosePersonal();
  act(() => Simulate.click(button('Xem và chỉnh sửa chi tiết')));
  const alternative = [...host.querySelectorAll('.entry-review li')].find(li => li.textContent.includes('nông sản'));
  const add = [...alternative.querySelectorAll('button')].find(el => el.textContent === 'Thêm nghĩa');
  act(() => Simulate.click(add));
  act(() => Simulate.click(button('Lưu 1 thẻ')));
  expect(save.mock.calls[0][0][0].meaning).toBe('tạo ra; nông sản, rau củ quả');
});

test('allows saving a differing meaning and lets the learner explicitly replace it', () => {
  const save = jest.fn();
  act(() => root.render(<BatchImportModal isOpen onClose={() => {}} onBatchSave={save}/>));
  setValue(host.querySelector('textarea'), 'practical: mặt trời');
  choosePersonal();
  expect(button('Lưu 1 thẻ').disabled).toBe(false);
  act(() => Simulate.click(button('Xem và chỉnh sửa chi tiết')));
  expect(button('Gợi ý xem lại 1')).toBeDefined();
  act(() => Simulate.click(button('Dùng nghĩa này')));
  expect(button('Lưu 1 thẻ').disabled).toBe(false);
  act(() => Simulate.click(button('Lưu 1 thẻ')));
  expect(save.mock.calls[0][0][0].meaning).toBe('thiết thực, thực tế');
});

test('automatically looks up a pasted English-only word', async () => {
  const previous = global.fetch;
  jest.useFakeTimers();
  global.fetch = jest.fn(async url => ({
    ok: true,
    json: async () => url.includes('dictionaryapi')
      ? [{ phonetic: '/ˈmɑːrʃmæloʊ/', meanings: [{ partOfSpeech: 'noun', definitions: [{ example: 'She toasted a marshmallow over the fire.' }] }] }]
      : [[[url.includes('dt=bd') ? 'kẹo dẻo' : 'Cô ấy nướng một viên kẹo dẻo trên lửa.']]]
  }));
  try {
    const save = jest.fn();
    act(() => root.render(<BatchImportModal isOpen onClose={() => {}} onBatchSave={save}/>));
    setValue(host.querySelector('textarea'), 'marshmallow');
    choosePersonal();
    await act(async () => { jest.advanceTimersByTime(900); });
    expect(button('Lưu 1 thẻ').disabled).toBe(false);
    act(() => Simulate.click(button('Lưu 1 thẻ')));
    expect(save.mock.calls[0][0][0]).toMatchObject({
      meaning: 'kẹo dẻo', example: 'She toasted a marshmallow over the fire.',
      exampleTranslation: 'Cô ấy nướng một viên kẹo dẻo trên lửa.'
    });
  } finally {
    global.fetch = previous;
    jest.useRealTimers();
  }
});


test('lets the learner save into an existing or new study deck', () => {
  const save = jest.fn();
  act(() => root.render(<BatchImportModal isOpen onClose={() => {}} onBatchSave={save}
    decks={[{ id: 'deck-1', title: 'Công việc' }]}/>));
  const paste = host.querySelector('textarea');
  setValue(paste, 'preorder');
  const select = label => [...host.querySelectorAll('label')].find(item =>
    item.firstChild.textContent === label).querySelector('select');
  expect(button('Lưu 1 thẻ').disabled).toBe(true);
  setValue(select('Lưu vào'), 'existing');
  expect(button('Lưu 1 thẻ').disabled).toBe(true);
  setValue(select('Chọn bộ học'), 'deck-1');
  act(() => Simulate.click(button('Lưu 1 thẻ')));
  expect(save.mock.calls[0][2]).toEqual({ id: 'deck-1' });
  setValue(select('Lưu vào'), 'new');
  const title = [...host.querySelectorAll('label')].find(item =>
    item.firstChild.textContent === 'Tên bộ học mới').querySelector('input');
  setValue(title, 'Bộ mới');
  act(() => Simulate.click(button('Lưu 1 thẻ')));
  expect(save.mock.calls[1][2]).toEqual({ title: 'Bộ mới' });
});


test('accounts for every row once and lets a learner accept an individual meaning', () => {
  const save = jest.fn();
  act(() => root.render(<BatchImportModal isOpen onClose={() => {}} onBatchSave={save}/>));
  setValue(host.querySelector('textarea'), 'preorder\nzzzzunknown\npractical: mặt trời\npractical: thực tế');
  choosePersonal();
  act(() => Simulate.click(button('Xem và chỉnh sửa chi tiết')));
  const filters = Object.fromEntries([...host.querySelectorAll('[data-group]')].map(item =>
    [item.dataset.group, Number(item.querySelector('strong').textContent)]));
  expect(filters).toEqual({ ready: 1, missing: 1, review: 1, duplicate: 1 });
  act(() => Simulate.click(button('Gợi ý xem lại 1')));
  expect(host.querySelectorAll('.batch-preview details')).toHaveLength(1);
  act(() => Simulate.click(button('Giữ nội dung dòng này')));
  expect(button('Lưu 2 thẻ').disabled).toBe(false);
  act(() => Simulate.click(button('Lưu 2 thẻ')));
  expect(save.mock.calls[0][0].map(card => card.word)).toEqual(['preorder', 'practical']);
  expect(save.mock.calls[0][0][1]).not.toHaveProperty('reviewAccepted');
  expect(save.mock.calls[0][0][1].meaning).toBe('mặt trời; thực tế');
});


test('saves a 178-line list even if examples are missing and merges three duplicate rows', () => {
  const save = jest.fn();
  act(() => root.render(<BatchImportModal isOpen onClose={() => {}} onBatchSave={save}/>));
  const lines = ['Putting on: đang mặc', 'Is polishing: đang đánh bóng', 'Charge: sạc pin, chả phí',
    ...Array.from({ length: 172 }, (_, index) => 'training phrase ' + index + ': nghĩa đã nhập'),
    'putting on: đang đeo', 'is polishing: đang lau bóng', 'training phrase 0: nghĩa bổ sung'];
  expect(lines).toHaveLength(178);
  setValue(host.querySelector('textarea'), lines.join('\n'));
  choosePersonal();
  expect(button('Lưu 175 thẻ').disabled).toBe(false);
  expect(host.querySelector('.batch-preview')).toBeNull();
  act(() => Simulate.click(button('Lưu 175 thẻ')));
  const cards = save.mock.calls[0][0];
  expect(cards).toHaveLength(175);
  expect(cards.find(card => card.word === 'Putting on').example).toMatch(/putting on his jacket/);
  expect(cards.find(card => card.word === 'Is polishing').exampleTranslation).toMatch(/lau bóng/);
  expect(cards.find(card => card.word === 'Charge').meaning).toBe('sạc pin, trả phí');
  expect(cards.find(card => card.word === 'training phrase 0').meaning).toBe('nghĩa đã nhập; nghĩa bổ sung');
  expect(cards.find(card => card.word === 'training phrase 1').example).toBe('');
  expect(getBatchDraft()).toBe('');
});

// Browser requests may create only password accounts in this reserved namespace.
// Never accept an email, role, confirmation flag or user ID from the request.
const attempts = new Map();
const windowMs = 15 * 60 * 1000;

module.exports = async function register(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const key = process.env.SUPABASE_SECRET_KEY;
  if (req.method === 'GET') return res.status(200).json({ enabled: Boolean(key) });
  if (req.method !== 'POST') return res.status(405).end();
  if (!key) return res.status(503).json({ message: 'Quản trị viên cần bật đăng ký bằng tên trên Vercel.' });
  const { username, password } = req.body || {};
  if (typeof username !== 'string' || !/^[a-z0-9_]{3,32}$/.test(username) ||
      typeof password !== 'string' || password.length < 10 || password.length > 72 ||
      Buffer.byteLength(password) > 72) {
    return res.status(400).json({ message: 'Kiểm tra tên đăng nhập và mật khẩu (ít nhất 10 ký tự, tối đa 72 byte).' });
  }
  const now = Date.now();
  for (const [ip, entry] of attempts) if (entry.until <= now) attempts.delete(ip);
  const ip = req.headers['x-vercel-forwarded-for'] || req.socket.remoteAddress;
  const entry = attempts.get(ip) || { count: 0, until: now + windowMs };
  if (++entry.count > 5) return res.status(429).json({ message: 'Đã thử nhiều lần. Hãy thử lại sau 15 phút.' });
  attempts.set(ip, entry);
  const url = process.env.REACT_APP_SUPABASE_URL || 'https://apmmaxhugqhnqhlzvuex.supabase.co';
  try {
    const result = await fetch(url + '/auth/v1/admin/users', {
      method: 'POST', headers: { apikey: key, Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: username + '@accounts.vocab.invalid', password, email_confirm: true }),
      signal: AbortSignal.timeout(10000)
    });
    if (result.ok) return res.status(201).json({ created: true });
    const error = await result.json();
    if (['email_exists', 'user_already_exists'].includes(error.code || error.error_code)) {
      return res.status(409).json({ message: 'Tên này đã được dùng. Hãy đăng nhập hoặc chọn tên khác.' });
    }
    return res.status(503).json({ message: 'Chưa tạo được tài khoản. Vui lòng thử lại sau.' });
  } catch {
    return res.status(503).json({ message: 'Chưa kết nối được dịch vụ đăng ký.' });
  }
};

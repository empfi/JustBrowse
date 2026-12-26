const $ = (s) => document.querySelector(s);
let needCode = false;
fetch('/api/auth').then((r) => r.json()).then((a) => {
  if (!a.setup) return;
  $('#title').textContent = 'Choose a password';
  $('#intro').textContent = 'You will use it to log in from now on, on any device.';
  $('#go').textContent = 'Set password';
  document.title = 'Set up - Private Browser';
  $('#password').autocomplete = 'new-password';
  $('#password').minLength = 8;
  $('#keep').classList.remove('hidden');
  needCode = a.code;
  $('#codeRow').classList.toggle('hidden', !needCode);
  $('#code').required = needCode;
}).catch(() => {}).finally(() => (needCode ? $('#code') : $('#password')).focus());

$('#show').onclick = () => {
  const on = $('#password').type === 'password';
  $('#password').type = on ? 'text' : 'password';
  $('#show').setAttribute('aria-pressed', on);
  $('#show').setAttribute('aria-label', on ? 'Hide password' : 'Show password');
  $('#show i').className = 'ph ' + (on ? 'ph-eye-slash' : 'ph-eye');
};

$('#f').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('#err').textContent = '';
  $('#go').disabled = true;
  try {
    const r = await fetch('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: $('#password').value, code: $('#code').value }) });
    const j = await r.json().catch(() => ({}));
    if (r.ok) return location.replace('/' + location.hash);
    $('#err').textContent = j.error || 'Something went wrong. Try again.';
    $('#password').select();
  } catch { $('#err').textContent = 'The server did not answer. Try again.'; }
  $('#go').disabled = false;
});

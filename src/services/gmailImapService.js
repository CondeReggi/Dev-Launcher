'use strict';

/**
 * Gmail via IMAP + contrasena de aplicacion (proveedor alternativo de la vista
 * "Codigos TuPase"). Sin OAuth ni proyecto de Google Cloud: el usuario activa la
 * verificacion en 2 pasos y genera una contrasena de aplicacion de 16 letras en
 * https://myaccount.google.com/apppasswords. Credenciales en la seccion `outlook`
 * de la config (`gmailUser` / `gmailAppPassword`, overrides.json gitignored).
 *
 * Devuelve los mensajes ya normalizados al mismo shape que usa outlookMailService
 * para extraer codigos: { id, subject, receivedDateTime, from, html, text, webLink }.
 */

const { ImapFlow } = require('imapflow');
const { simpleParser } = require('mailparser');

function makeClient(user, appPassword) {
  return new ImapFlow({
    host: 'imap.gmail.com',
    port: 993,
    secure: true,
    // Google muestra la contrasena de aplicacion en grupos de 4 con espacios.
    auth: { user, pass: String(appPassword || '').replace(/\s+/g, '') },
    logger: false
  });
}

function friendlyError(e) {
  const msg = (e && (e.responseText || e.message)) || String(e);
  if (e && (e.authenticationFailed || /AUTHENTICATIONFAILED|Invalid credentials/i.test(msg))) {
    return new Error('Gmail rechazo el login. Revisa el mail y la contrasena de aplicacion (https://myaccount.google.com/apppasswords); la contrasena normal de Google no sirve.');
  }
  return new Error(`Error IMAP con Gmail: ${msg}`);
}

async function withClient(user, appPassword, fn) {
  if (!user || !appPassword) {
    throw new Error('Falta gmailUser o gmailAppPassword. Configuralos en Configuracion -> tab "Outlook".');
  }
  const client = makeClient(user, appPassword);
  try {
    await client.connect();
  } catch (e) {
    throw friendlyError(e);
  }
  try {
    return await fn(client);
  } catch (e) {
    throw friendlyError(e);
  } finally {
    try { await client.logout(); } catch (_) { /* ignore */ }
  }
}

async function testLogin(user, appPassword, log) {
  log && log('info', `Conectando a imap.gmail.com como ${user}...`);
  await withClient(user, appPassword, async () => {});
  log && log('success', 'Login IMAP correcto.');
  return { account: user };
}

// "Todos los mensajes" (\All) para no perder correos archivados o con etiqueta;
// el nombre real depende del idioma de la cuenta, por eso se busca por special-use.
async function pickMailbox(client) {
  const boxes = await client.list();
  const all = boxes.find(b => b.specialUse === '\\All');
  return all ? all.path : 'INBOX';
}

async function fetchMessages({ user, appPassword, sender, since, max }, log) {
  return withClient(user, appPassword, async (client) => {
    const mailbox = await pickMailbox(client);
    log && log('info', `Buscando en "${mailbox}" correos de ${sender} desde ${since.toISOString().slice(0, 10)}...`);
    const lock = await client.getMailboxLock(mailbox);
    try {
      const uids = await client.search({ from: sender, since }, { uid: true }) || [];
      // Los UIDs crecen con la llegada: los ultimos son los mas nuevos.
      const wanted = uids.slice(-max);
      log && log('info', `Correos encontrados: ${uids.length}${uids.length > wanted.length ? ` (se procesan los ultimos ${wanted.length})` : ''}.`);

      const out = [];
      if (!wanted.length) return out;
      for await (const msg of client.fetch(wanted, { uid: true, source: true, emailId: true }, { uid: true })) {
        const parsed = await simpleParser(msg.source);
        const fromAddr = (parsed.from && parsed.from.value && parsed.from.value[0] && parsed.from.value[0].address) || '';
        // X-GM-MSGID (decimal) -> hex es el id que usa la URL web de Gmail.
        let webLink = '';
        try { if (msg.emailId) webLink = `https://mail.google.com/mail/u/0/#all/${BigInt(msg.emailId).toString(16)}`; }
        catch (_) { /* sin link */ }
        out.push({
          id: msg.emailId || String(msg.uid),
          subject: parsed.subject || '',
          receivedDateTime: (parsed.date || new Date()).toISOString(),
          from: fromAddr,
          html: typeof parsed.html === 'string' ? parsed.html : '',
          text: parsed.text || '',
          webLink
        });
        if (out.length % 20 === 0) log && log('info', `Correos procesados: ${out.length}...`);
      }
      return out;
    } finally {
      lock.release();
    }
  });
}

module.exports = { testLogin, fetchMessages };

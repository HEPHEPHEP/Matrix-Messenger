/**
 * Beispieldaten der Demo: die erfundene „Praxis am Musterplatz" mit Team, Räumen, Direktnachrichten,
 * einem Sprachkanal, einer offenen Einladung und Verlauf der letzten Tage. Alle Personen sind erfunden.
 */
import type { Json, Role } from '../lib/types';
import { POLL_RESPONSE, POLL_START, pollResponseContent, pollStartContent } from '../lib/polls';
import { protocolPdf, SEED_FILES, vacationCsv } from './media';
import {
  CALL_MEMBER,
  type DemoServer,
  ME,
  MEGOLM,
  policyPowerLevels,
  randomId,
  type RoomRec,
  SERVER,
  type StoredEvent,
  textContent,
  type UserRec,
  VOICE_MARKER,
} from './server';

const uid = (local: string) => `@${local}:${SERVER}`;

export const PEOPLE = {
  max: { id: ME, name: 'Max Mustermann' },
  anna: { id: uid('anna.becker'), name: 'Dr. Anna Becker' },
  jonas: { id: uid('jonas.weber'), name: 'Dr. Jonas Weber' },
  lea: { id: uid('lea.schmidt'), name: 'Lea Schmidt' },
  sophie: { id: uid('sophie.wagner'), name: 'Sophie Wagner' },
  mehmet: { id: uid('mehmet.yilmaz'), name: 'Mehmet Yilmaz' },
  tim: { id: uid('tim.hoffmann'), name: 'Tim Hoffmann' },
  petra: { id: uid('petra.krause'), name: 'Petra Krause' },
} as const;

export type Person = (typeof PEOPLE)[keyof typeof PEOPLE];

const rid = (local: string) => `!${local}:${SERVER}`;

export const ROOMS = {
  team: rid('praxisteam'),
  empfang: rid('empfang'),
  labor: rid('labor'),
  aerzte: rid('aerzte'),
  it: rid('it-technik'),
  voice: rid('teambesprechung'),
  fortbildung: rid('fortbildung'),
  qz: rid('qualitaetszirkel'),
  dmAnna: rid('dm-anna'),
  dmLea: rid('dm-lea'),
  dmMehmet: rid('dm-mehmet'),
  notes: rid('notizen'),
} as const;

const svg = (body: string) =>
  `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">${body}</svg>`)}`;

const EMOJI = [
  {
    shortcode: 'kaffee',
    by: PEOPLE.tim.id,
    url: svg(
      '<path d="M22 6c-3 4 3 7 0 11M32 4c-3 4 3 7 0 11M42 6c-3 4 3 7 0 11" fill="none" stroke="#9ca3af" stroke-width="3" stroke-linecap="round"/>' +
        '<path d="M8 24h40v11a18 18 0 0 1-18 18h-4A18 18 0 0 1 8 35z" fill="#b45309"/>' +
        '<path d="M48 28h3a8 8 0 0 1 0 16h-5" fill="none" stroke="#b45309" stroke-width="5"/>' +
        '<rect x="4" y="55" width="48" height="5" rx="2.5" fill="#78350f"/>',
    ),
  },
  {
    shortcode: 'praxis',
    by: PEOPLE.anna.id,
    url: svg('<rect x="4" y="4" width="56" height="56" rx="14" fill="#0f766e"/><path d="M26 13h12v13h13v12H38v13H26V38H13V26h13z" fill="#fff"/>'),
  },
  {
    shortcode: 'erledigt',
    by: PEOPLE.mehmet.id,
    url: svg(
      '<circle cx="32" cy="32" r="28" fill="#16a34a"/><path d="M19 33l9 9 17-19" fill="none" stroke="#fff" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/>',
    ),
  },
];

/** Direktnachrichten, Notizen und der Ärzte-Raum sind Ende-zu-Ende-verschlüsselt. */
const ENCRYPTION = { type: 'm.room.encryption', content: { algorithm: MEGOLM } };

export function seed(s: DemoServer) {
  const now = Date.now();
  const DAY = 86_400_000;
  /** Uhrzeit vor einigen Tagen (mit etwas Streuung bei den Sekunden) */
  const at = (daysAgo: number, h: number, m: number) => {
    const d = new Date(now - daysAgo * DAY);
    d.setHours(h, m, Math.floor(Math.random() * 40), 0);
    return Math.min(d.getTime(), now - 10 * 60_000);
  };
  const ago = (minutes: number) => now - minutes * 60_000 - Math.floor(Math.random() * 15_000);
  const P = PEOPLE;

  /* ── Personen ─────────────────────────────────────────────────────── */
  const user = (
    p: Person,
    o: { role: Role; ldap: Role | null; presence: UserRec['presence']; status: string; since: number; deactivated?: boolean },
  ) => {
    s.d.users[p.id] = {
      id: p.id,
      displayname: p.name,
      password: randomId(16),
      manualRole: o.role,
      ldapRole: o.ldap,
      authMethod: p.id === ME ? 'local' : 'ldap',
      deactivated: !!o.deactivated,
      created: now - o.since * DAY,
      lastLogin: o.deactivated ? now - 40 * DAY : now - Math.floor(Math.random() * 5 * 3_600_000),
      presence: o.presence,
      statusMsg: o.status,
      homeStatus: o.status,
      lastActive: now - Math.floor(Math.random() * 20 * 60_000),
      presencePos: s.nextPos(),
    };
  };
  user(P.max, { role: 'admin', ldap: null, presence: 'online', status: '', since: 720 });
  user(P.anna, { role: 'user', ldap: 'admin', presence: 'busy', status: 'In der Sprechstunde', since: 720 });
  user(P.jonas, { role: 'user', ldap: 'moderator', presence: 'unavailable', status: 'Hausbesuche', since: 700 });
  user(P.lea, { role: 'user', ldap: 'user', presence: 'online', status: '', since: 650 });
  user(P.sophie, { role: 'user', ldap: 'user', presence: 'online', status: 'Im Labor', since: 500 });
  user(P.mehmet, { role: 'moderator', ldap: 'user', presence: 'online', status: 'Im Homeoffice', since: 690 });
  user(P.tim, { role: 'user', ldap: 'user', presence: 'online', status: '', since: 120 });
  user(P.petra, { role: 'user', ldap: 'user', presence: 'offline', status: '', since: 900, deactivated: true });

  s.d.settings.ldap = {
    server: 'ldaps://dc01.praxis.local',
    domain: 'PRAXIS',
    base_dn: 'DC=praxis,DC=local',
    bind_user: 'svc-messenger',
    bind_password: 'gespeichert',
    admin_group: 'matrix-admins',
    moderator_group: 'matrix-moderators',
  };
  s.d.emoji = EMOJI.map((e) => ({ id: randomId(10), shortcode: e.shortcode, animated: false, uploaded_by: e.by, dataUrl: e.url }));

  /* ── Hilfen ───────────────────────────────────────────────────────── */
  const say = (r: RoomRec, p: Person, ts: number, text: string, o: { reply?: StoredEvent; mentions?: Person[] } = {}) => {
    const content = textContent(text, o.mentions ?? []);
    if (o.reply) content['m.relates_to'] = { 'm.in_reply_to': { event_id: o.reply.event_id } };
    return s.sendMessage(r, p.id, content, { ts });
  };
  const react = (r: RoomRec, ev: StoredEvent, key: string, people: Person[], minutesLater = 2) =>
    people.forEach((p, i) => s.react(r, p.id, ev.event_id, key, ev.origin_server_ts + (minutesLater + i * 1.5) * 60_000));
  const read = (r: RoomRec, people: Person[], ev: StoredEvent, minutesLater = 3) =>
    people.forEach((p, i) => s.setReceipt(r, p.id, ev.event_id, Math.min(now - 30_000, ev.origin_server_ts + (minutesLater + i) * 60_000)));
  const media = (spec: { id: string; name: string; mimetype: string }, size: number, caption: string, extra: Json = {}): Json => ({
    msgtype: spec.mimetype.startsWith('image/') ? 'm.image' : 'm.file',
    body: caption || spec.name,
    filename: spec.name,
    url: `mxc://${SERVER}/${spec.id}`,
    info: { mimetype: spec.mimetype, size, ...extra },
  });
  const group = (
    id: string,
    creator: Person,
    name: string,
    topic: string,
    members: Person[],
    o: { created: number; public?: boolean; voice?: boolean; encrypted?: boolean; levels?: Person[]; mods?: Person[]; alias?: string },
  ) => {
    const levels: Record<string, number> = {};
    for (const p of o.levels ?? []) levels[p.id] = 100;
    for (const p of o.mods ?? []) levels[p.id] = 50;
    const r = s.createRoom(creator.id, {
      id,
      name,
      topic,
      preset: o.public ? 'public_chat' : 'private_chat',
      publish: o.public,
      alias: o.alias,
      powerLevels: policyPowerLevels(creator.id, levels),
      initialState: [
        ...(o.voice ? [{ type: VOICE_MARKER, content: { type: 'voice' } }] : []),
        ...(o.encrypted ? [ENCRYPTION] : []),
      ],
      ts: o.created,
    });
    members.forEach((p, i) => {
      if (p.id !== creator.id) s.setMembership(r, p.id, 'join', p.id, {}, o.created + (i + 1) * 4 * 60_000);
    });
    return r;
  };
  const dm = (id: string, creator: Person, other: Person, created: number) => {
    const r = s.createRoom(creator.id, {
      id,
      preset: 'trusted_private_chat',
      isDirect: true,
      invite: [other.id],
      initialState: [ENCRYPTION],
      ts: created,
    });
    s.setMembership(r, other.id, 'join', other.id, {}, created + 2 * 60_000);
    return r;
  };
  const all = [P.max, P.anna, P.jonas, P.lea, P.sophie, P.mehmet, P.tim];

  /* ── Praxisteam ───────────────────────────────────────────────────── */
  const team = group(ROOMS.team, P.max, 'Praxisteam', 'Allgemeines für das ganze Team – bitte nur Wichtiges 🙂', [...all, P.petra], {
    created: at(60, 9, 0),
    public: true,
    alias: `#praxisteam:${SERVER}`,
    levels: [P.anna],
    mods: [P.jonas],
  });
  s.setMembership(team, P.petra.id, 'leave', P.petra.id, {}, at(21, 16, 30));
  const t1 = say(team, P.anna, at(3, 8, 2), 'Guten Morgen zusammen! Ab nächster Woche haben wir mittwochs nachmittags bis 18 Uhr geöffnet. Die neuen Zeiten hängen ab heute auch an der Eingangstür.');
  react(team, t1, '👍', [P.lea, P.sophie, P.tim, P.max]);
  react(team, t1, '🎉', [P.jonas], 4);
  say(team, P.lea, at(3, 8, 9), 'Danke! Ich passe die Ansage auf dem Anrufbeantworter an.', { reply: t1 });
  const t2 = say(team, P.max, at(2, 12, 31), 'Die Teambesprechung ist diese Woche am Donnerstag um 13:15 Uhr im Sprachkanal **Teambesprechung**. Wer nicht kann, bitte kurz Bescheid geben.');
  say(team, P.tim, at(2, 12, 40), 'Ich bin Donnerstag in der Berufsschule, lese aber das Protokoll.');
  say(team, P.jonas, at(2, 12, 44), 'Passt, ich bin dabei.', { reply: t2 });
  const t3 = say(team, P.tim, at(1, 9, 15), 'Kaffee ist frisch gekocht :kaffee:');
  react(team, t3, '❤️', [P.sophie, P.lea]);
  const t4 = s.sendMessage(team, P.sophie.id, media(SEED_FILES.dienstplan, 58_342, 'Hier der Dienstplan für nächste Woche. Änderungswünsche bitte bis Freitag an mich.', { w: SEED_FILES.dienstplan.w, h: SEED_FILES.dienstplan.h }), { ts: at(1, 17, 5) });
  react(team, t4, '👍', [P.lea, P.tim, P.anna]);
  const t5 = say(team, P.lea, at(1, 17, 20), 'Danke Sophie! Ich tausche am Dienstag mit Tim.');
  s.edit(team, P.lea.id, t5, 'Danke Sophie! Ich tausche am Dienstag mit Tim, ist schon abgesprochen.', at(1, 17, 22));
  read(team, [P.max], t5, 30);
  read(team, [P.jonas], t5, 75);
  // Umfrage: Max hat noch nicht abgestimmt und sieht das Ergebnis nach seiner Stimme
  const poll = s.sendMessage(
    team,
    P.lea.id,
    pollStartContent('Weihnachtsfeier: Welcher Termin passt euch?', ['Freitag, 18. Dezember', 'Samstag, 19. Dezember', 'Freitag, 8. Januar']),
    { type: POLL_START, ts: ago(95) },
  );
  ([[P.anna, 'a1'], [P.sophie, 'a1'], [P.tim, 'a3'], [P.jonas, 'a1'], [P.mehmet, 'a2']] as const).forEach(([p, answer], i) =>
    s.sendMessage(team, p.id, pollResponseContent(poll.event_id, [answer]), { type: POLL_RESPONSE, ts: ago(90 - i * 6) }),
  );
  read(team, [P.anna, P.sophie, P.tim, P.jonas, P.mehmet], poll, 2);
  const t6 = say(team, P.anna, ago(52), '@Max Mustermann kannst du bitte die Bestellung beim Praxisbedarf noch einmal prüfen? Laut Bestätigung fehlen die Handschuhe in Größe M.', { mentions: [P.max] });
  read(team, [P.tim], t6, 6);
  const t7 = say(team, P.mehmet, ago(34), 'Kurzer Hinweis: Heute Abend spiele ich Updates auf dem Praxisserver ein. Bitte vor Feierabend alle Programme schließen und die Rechner **nicht** ausschalten.');
  react(team, t7, '👍', [P.lea, P.anna], 1);
  react(team, t7, '🙏', [P.sophie], 3);
  read(team, [P.anna, P.lea, P.sophie], t7, 2);

  /* ── Empfang ──────────────────────────────────────────────────────── */
  const empfang = group(ROOMS.empfang, P.max, 'Empfang', 'Termine, Rückrufe und Patientenanfragen', [P.max, P.lea, P.sophie, P.tim, P.anna], {
    created: at(58, 10, 0),
    mods: [P.lea],
  });
  say(empfang, P.lea, at(2, 8, 31), 'Herr K. hat wegen seines Folgerezepts angerufen. Ich habe es Dr. Weber in die Mappe gelegt.');
  say(empfang, P.sophie, at(2, 8, 33), 'Danke, Lea!');
  const e1 = say(empfang, P.max, at(1, 10, 12), 'Die Wartezimmer-Anzeige läuft wieder – war nur ein Wackelkontakt am Netzteil.');
  react(empfang, e1, '🎉', [P.lea]);
  react(empfang, e1, '👍', [P.tim, P.anna], 3);
  read(empfang, [P.anna], e1, 20);
  const e2 = say(empfang, P.lea, ago(18), 'Kann nachher jemand für eine halbe Stunde den Empfang übernehmen? Ich muss kurz zur Bank.');
  say(empfang, P.tim, ago(15), 'Ich kann das machen! 🙋', { reply: e2 });
  const e4 = say(empfang, P.lea, ago(14), 'Super, danke Tim!');
  read(empfang, [P.tim, P.sophie], e4, 1);

  /* ── Labor ────────────────────────────────────────────────────────── */
  const labor = group(ROOMS.labor, P.max, 'Labor', 'Proben, Befunde und Geräte', [P.max, P.sophie, P.jonas, P.anna], {
    created: at(55, 11, 0),
    levels: [P.jonas, P.anna],
    mods: [P.sophie],
  });
  say(labor, P.sophie, at(3, 9, 40), 'Die große Zentrifuge macht wieder komische Geräusche. Der Service kommt nächste Woche.');
  say(labor, P.jonas, at(3, 9, 52), 'Danke. Bis dahin bitte die kleine Zentrifuge im Nebenraum nutzen.');
  const l1 = s.sendMessage(labor, P.sophie.id, media(SEED_FILES.protokoll, protocolPdf().size, 'Hier das Kalibrierprotokoll vom Photometer – alles im grünen Bereich.'), { ts: at(1, 14, 20) });
  react(labor, l1, '👍', [P.jonas], 9);
  say(labor, P.jonas, at(1, 14, 33), 'Super, danke! Kannst du es bitte auch im QM-Ordner ablegen?');
  const l3 = say(labor, P.sophie, at(1, 14, 35), 'Ist schon drin :erledigt:');
  read(labor, [P.max, P.jonas, P.anna], l3, 12);

  /* ── Ärzte ────────────────────────────────────────────────────────── */
  const aerzte = group(ROOMS.aerzte, P.max, 'Ärzte', 'Ärztliche Abstimmung und Vertretungen', [P.max, P.anna, P.jonas], {
    created: at(57, 12, 0),
    encrypted: true,
    levels: [P.anna, P.jonas],
  });
  say(aerzte, P.anna, at(2, 18, 2), 'Jonas, übernimmst du am Dienstag meine Nachmittagssprechstunde? Ich bin beim Qualitätszirkel.');
  say(aerzte, P.jonas, at(2, 18, 15), 'Ja, mache ich. Trägst du mir die offenen Befunde in die Liste ein?');
  const a3 = say(aerzte, P.anna, at(2, 18, 16), 'Mache ich heute noch.');
  s.edit(aerzte, P.anna.id, a3, 'Erledigt – die Liste ist aktuell. ✔️', at(2, 20, 41));
  const a4 = say(aerzte, P.jonas, at(1, 7, 58), 'Danke dir! @Max Mustermann bitte für Dienstagnachmittag keine Neupatienten bei mir einplanen.', { mentions: [P.max] });
  const a5 = say(aerzte, P.max, at(1, 8, 20), 'Ist notiert, Lea weiß Bescheid.', { reply: a4 });
  react(aerzte, a5, '👍', [P.jonas], 4);
  read(aerzte, [P.anna, P.jonas], a5, 6);

  /* ── IT & Technik ─────────────────────────────────────────────────── */
  const it = group(ROOMS.it, P.mehmet, 'IT & Technik', 'Störungen, Updates und Zugänge – Ansprechpartner: Mehmet', [P.mehmet, P.max, P.tim, P.lea, P.sophie], {
    created: at(59, 15, 0),
    public: true,
    alias: `#it:${SERVER}`,
    levels: [P.max],
  });
  const i1 = say(it, P.tim, at(3, 16, 10), 'Der Drucker am Empfang meldet Papierstau, aber es ist gar kein Papier drin 🤔');
  say(it, P.mehmet, at(3, 16, 18), 'Hinten die Klappe öffnen, da klemmt meistens ein Schnipsel. Wenn das nicht hilft, schaue ich per Fernwartung drauf.', { reply: i1 });
  const i3 = say(it, P.tim, at(3, 16, 25), 'Das war\'s, danke!');
  react(it, i3, '👍', [P.mehmet]);
  say(
    it,
    P.mehmet,
    at(2, 9, 0),
    'Falls jemand den VPN-Zugang fürs Homeoffice neu einrichten muss:\n```\nServer:    vpn.praxis.example\nProtokoll: WireGuard\nPort:      51820\n```\nDie persönlichen Zugangsdaten bekommt ihr bei mir.',
  );
  const i5 = say(it, P.lea, at(1, 11, 47), 'Das Gäste-WLAN ist sehr langsam – liegt das an uns?');
  const i6 = say(it, P.mehmet, at(1, 11, 58), 'Nein, das ist eine Störung beim Anbieter. Sollte heute Nachmittag behoben sein.', { reply: i5 });
  read(it, [P.max, P.lea, P.tim, P.sophie], i6, 15);

  /* ── Sprachkanal Teambesprechung ──────────────────────────────────── */
  const voice = group(ROOMS.voice, P.max, 'Teambesprechung', 'Sprachkanal für Besprechungen und kurze Abstimmungen', all, {
    created: at(45, 9, 30),
    public: true,
    voice: true,
    alias: `#teambesprechung:${SERVER}`,
    levels: [P.anna],
  });
  say(voice, P.max, at(7, 13, 50), 'Hier können wir uns jederzeit kurz zusammenschalten – einfach auf **Beitreten** klicken.');
  const v2 = say(voice, P.anna, at(2, 13, 46), 'Danke für die gute Besprechung! Das Protokoll liegt im Ordner Team/Protokolle.');
  react(voice, v2, '👍', [P.max, P.lea, P.sophie]);
  read(voice, [P.max, P.jonas, P.lea, P.sophie, P.mehmet], v2, 10);
  for (const [p, muted] of [
    [P.lea, false],
    [P.tim, true],
  ] as const) {
    s.addEvent(voice, {
      type: CALL_MEMBER,
      state_key: p.id,
      sender: p.id,
      ts: ago(7),
      content: {
        device_id: `DEMO-${p.id.slice(1, 4).toUpperCase()}`,
        session_id: randomId(16),
        joined_ts: ago(7),
        expires_ts: now + 4 * 3_600_000,
        muted,
      },
    });
  }

  /* ── Öffentlicher Raum, dem Max noch nicht angehört ───────────────── */
  const fortbildung = group(ROOMS.fortbildung, P.anna, 'Fortbildung', 'Fortbildungsangebote, Kurse und Termine', [P.anna, P.jonas, P.sophie, P.lea], {
    created: at(30, 12, 0),
    public: true,
    alias: `#fortbildung:${SERVER}`,
  });
  say(fortbildung, P.anna, at(5, 12, 0), 'Hier sammeln wir Fortbildungsangebote. Wer Interesse hat, trägt sich einfach ein.');
  say(fortbildung, P.sophie, at(4, 15, 10), 'Ich würde gern den Kurs zur Notfallversorgung im Frühjahr machen.');
  say(fortbildung, P.anna, at(4, 15, 30), 'Sehr gern, das unterstützen wir!');

  /* ── Offene Einladung ─────────────────────────────────────────────── */
  const qz = group(ROOMS.qz, P.anna, 'Qualitätszirkel', 'Vorbereitung der nächsten Treffen', [P.anna, P.jonas], {
    created: at(9, 14, 0),
    mods: [P.jonas],
  });
  say(qz, P.anna, at(9, 14, 5), 'Hier bereiten wir die Treffen des Qualitätszirkels vor.');
  s.setMembership(qz, ME, 'invite', P.anna.id, {}, ago(70));
  say(qz, P.anna, ago(69), 'Ich habe Max eingeladen, damit er die Organisation der Treffen übernehmen kann.');

  /* ── Direktnachrichten ────────────────────────────────────────────── */
  const dmAnna = dm(ROOMS.dmAnna, P.anna, P.max, at(50, 8, 0));
  say(dmAnna, P.anna, at(1, 19, 12), 'Danke für die schnelle Hilfe heute mit der Abrechnung!');
  say(dmAnna, P.max, at(1, 19, 20), 'Gerne! Die restlichen Fälle schaue ich mir morgen früh an.');
  say(dmAnna, P.anna, ago(26), 'Hast du heute kurz Zeit für ein Gespräch wegen der Einarbeitung der neuen Kollegin?');

  const dmLea = dm(ROOMS.dmLea, P.lea, P.max, at(48, 9, 0));
  say(dmLea, P.lea, at(3, 11, 30), 'Kannst du mir die Vorlage für die Urlaubsplanung schicken?');
  s.sendMessage(dmLea, ME, media(SEED_FILES.urlaub, vacationCsv().size, ''), { ts: at(3, 11, 42) });
  const d3 = say(dmLea, P.lea, at(3, 11, 45), 'Perfekt, danke! 😊');
  read(dmLea, [P.max], d3, 4);

  const dmMehmet = dm(ROOMS.dmMehmet, P.max, P.mehmet, at(47, 10, 0));
  say(dmMehmet, P.max, at(2, 8, 47), 'Hi Mehmet, der Laptop im Besprechungsraum startet nicht mehr. Kannst du mal schauen?');
  say(dmMehmet, P.mehmet, at(2, 9, 3), 'Klar, ich bin heute Nachmittag sowieso in der Praxis und bringe ein Ersatznetzteil mit.');
  const m3 = say(dmMehmet, P.mehmet, at(2, 15, 30), 'Erledigt – es war tatsächlich das Netzteil. Das alte habe ich mitgenommen.');
  react(dmMehmet, m3, '🙏', [P.max], 6);
  read(dmMehmet, [P.max], m3, 5);

  const notes = s.createRoom(ME, {
    id: ROOMS.notes,
    preset: 'trusted_private_chat',
    isDirect: true,
    name: 'Notizen',
    initialState: [ENCRYPTION],
    ts: at(40, 18, 0),
  });
  say(notes, P.max, at(3, 17, 45), 'Themen für die Teambesprechung:\n- Urlaubsplanung\n- neue Telefonzeiten\n- Fortbildungsbudget');
  say(notes, P.max, at(1, 16, 2), '**Nicht vergessen:** Wartungsvertrag für die Zentrifuge verlängern');

  s.setAccountData('m.direct', {
    [P.anna.id]: [dmAnna.id],
    [P.lea.id]: [dmLea.id],
    [P.mehmet.id]: [dmMehmet.id],
    [ME]: [notes.id],
  });
  // Ein lebhafter Raum ist stummgeschaltet: nur Erwähnungen zählen
  s.setRoomMuted(it.id, true);
  // Verschlüsselt wird der Verlauf erst, wenn Max' Gerät Schlüssel hat (beim ersten Sync, siehe simcrypto.ts)
  s.d.keys.pendingRooms = Object.values(s.d.rooms)
    .filter((r) => s.isEncrypted(r))
    .map((r) => r.id);
}

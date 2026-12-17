/**
 * Simulation für die Demo: Die erfundenen Kolleginnen und Kollegen lesen Nachrichten, tippen, antworten,
 * reagieren, wechseln ihren Status, treten Räumen und dem Sprachkanal bei – alles nur im Browser.
 */
import { isPollStart, parsePoll, POLL_RESPONSE } from '../lib/polls';
import type { Json } from '../lib/types';
import { PEOPLE, type Person, ROOMS } from './seed';
import {
  CALL_MEMBER,
  type DemoServer,
  isEditEvent,
  ME,
  randomId,
  type RoomRec,
  type StoredEvent,
  textContent,
  VOICE_MARKER,
} from './server';
import { SimCrypto } from './simcrypto';

const rnd = (min: number, max: number) => min + Math.random() * (max - min);
const pick = <T,>(list: readonly T[]): T | undefined => list[Math.floor(Math.random() * list.length)];
const chance = (p: number) => Math.random() < p;
const CALL_TTL = 4 * 3_600_000;

/* ── Antworten ──────────────────────────────────────────────────────────── */

const REPLIES = {
  hello: ['Hallo {name}! 👋', 'Moin {name}, was gibt’s?', 'Hallo! Wie kann ich helfen?', 'Hi {name} 🙂'],
  thanks: ['Gerne! 😊', 'Immer gern.', 'Kein Problem!', 'Dafür nicht 🙂'],
  image: ['Danke, sieht gut aus! 👍', 'Bild ist angekommen, danke.', 'Super, danke fürs Schicken!'],
  file: ['Danke, ist angekommen – ich schaue es mir gleich an.', 'Hab die Datei, danke!', 'Perfekt, danke dir.'],
  emote: ['😄', 'Haha 😄', '😂'],
  call: ['Ich komme gleich in den Sprachkanal.', 'Passt, ich bin in fünf Minuten dabei.', 'Gerade schlecht – geht es in einer halben Stunde?'],
  schedule: ['Ich schaue kurz in den Kalender … ja, das passt.', 'Heute wird es knapp, morgen früh ginge.', 'Passt mir gut.'],
  question: [
    'Gute Frage – ich kläre das und melde mich gleich.',
    'Ja, so machen wir das.',
    'Ich glaube schon, schaue aber noch einmal nach.',
    'Da bin ich mir nicht sicher. Lass uns das in der Teambesprechung klären.',
  ],
  generic: ['Alles klar! 👍', 'Okay, verstanden.', 'Danke für die Info!', 'Mache ich.', 'Gut zu wissen.', '👍'],
};

interface Persona {
  generic: string[];
  question: string[];
  topics?: RegExp;
  topicReplies?: string[];
}

const PERSONAS: Record<string, Persona> = {
  [PEOPLE.anna.id]: {
    generic: ['Danke dir, {name}!', 'Gut, dann machen wir es so.', 'Prima, danke.'],
    question: ['Lass uns das kurz nach der Sprechstunde besprechen.'],
    topics: /(patient|befund|rezept|sprechstunde|praxis|abrechnung|kollegin)/,
    topicReplies: ['Das schaue ich mir nach der Sprechstunde an.', 'Danke, ich kümmere mich darum.', 'Gern – passt es dir um halb fünf?'],
  },
  [PEOPLE.jonas.id]: {
    generic: ['Passt.', 'Danke, ist notiert.'],
    question: ['Kann ich dir nach den Hausbesuchen beantworten.'],
    topics: /(befund|labor|probe|hausbesuch|vertretung|sprechstunde)/,
    topicReplies: ['Die Befunde schaue ich mir heute Nachmittag an.', 'Ich übernehme das, kein Problem.'],
  },
  [PEOPLE.lea.id]: {
    generic: ['Alles klar, mache ich! 😊', 'Ist notiert.'],
    question: ['Ich frage kurz am Empfang nach und melde mich.'],
    topics: /(termin|anruf|rückruf|patient|empfang|telefon|urlaub|dienstplan)/,
    topicReplies: ['Ich trage es gleich im Kalender ein.', 'Ich rufe nachher zurück und gebe dir Bescheid.', 'Mache ich, sobald am Empfang etwas Ruhe ist.'],
  },
  [PEOPLE.sophie.id]: {
    generic: ['Okay, danke!', 'Mache ich, sobald ich aus dem Labor raus bin.'],
    question: ['Ich schaue nach, sobald die Proben durch sind.'],
    topics: /(labor|probe|zentrifuge|gerät|befund|dienstplan|kalibrier)/,
    topicReplies: ['Ich schaue gleich im Labor nach.', 'Die Proben sind schon auf dem Weg.', 'Steht schon auf meiner Liste.'],
  },
  [PEOPLE.mehmet.id]: {
    generic: ['Alles klar 👍', 'Okay, danke für die Info.'],
    question: ['Ich prüfe das und melde mich.'],
    topics:
      /(drucker|pc\b|computer|rechner|laptop|wlan|internet|passwort|server|update|vpn|scanner|bildschirm|maus|tastatur|mail|kartenleser|software|programm|messenger|technik|kabel)/,
    topicReplies: [
      'Ich schaue mir das per Fernwartung an.',
      'Hast du es schon mit einem Neustart probiert? 😉',
      'Schick mir bitte einen Screenshot der Fehlermeldung.',
      'Ich bin morgen früh in der Praxis, dann tausche ich das aus.',
    ],
  },
  [PEOPLE.tim.id]: {
    generic: ['Okay, mach ich! 👍', 'Alles klar!', 'Geht klar 😊'],
    question: ['Weiß ich leider nicht – frag am besten Lea.'],
  },
};

const GREETINGS = ['Hallo zusammen! 👋', 'Danke fürs Hinzufügen!', 'Hallo! Schön, dass es den Raum gibt.'];

interface Chatter {
  room: string;
  from: Person;
  text: string;
  then?: { from: Person; text: string; delay: number; reply?: boolean };
}

const P = PEOPLE;
const CHATTER: Chatter[] = [
  {
    room: ROOMS.team,
    from: P.lea,
    text: 'Die Post ist da – zwei Pakete fürs Labor stehen am Empfang.',
    then: { from: P.sophie, text: 'Danke, ich hole sie gleich ab!', delay: 20_000 },
  },
  {
    room: ROOMS.team,
    from: P.sophie,
    text: 'Wer hat das Ladekabel aus dem Pausenraum ausgeliehen? 🙂',
    then: { from: P.tim, text: 'Oh, das war ich – bringe ich sofort zurück!', delay: 25_000, reply: true },
  },
  { room: ROOMS.team, from: P.jonas, text: 'Ich bin jetzt in der Mittagspause. Bei Notfällen bitte anrufen.' },
  {
    room: ROOMS.team,
    from: P.tim,
    text: 'In der Küche steht Kuchen – Sophie hat heute Geburtstag! 🎂',
    then: { from: P.anna, text: 'Alles Gute, Sophie! 🎉', delay: 30_000 },
  },
  { room: ROOMS.empfang, from: P.lea, text: 'Eine Patientin hat für heute abgesagt – am Nachmittag ist ein Termin frei geworden.' },
  {
    room: ROOMS.empfang,
    from: P.sophie,
    text: 'Kann jemand kurz ans Telefon? Ich bin noch im Labor.',
    then: { from: P.tim, text: 'Bin dran!', delay: 15_000, reply: true },
  },
  { room: ROOMS.empfang, from: P.tim, text: 'Der Rückruf bei Frau M. ist erledigt, sie kommt morgen vorbei.' },
  { room: ROOMS.empfang, from: P.lea, text: 'Das Wartezimmer ist gerade ziemlich voll – wir haben etwa 20 Minuten Verzug.' },
  { room: ROOMS.labor, from: P.sophie, text: 'Die Proben von heute Vormittag sind abgeholt worden.' },
  {
    room: ROOMS.labor,
    from: P.jonas,
    text: 'Die Befunde von gestern habe ich alle durchgesehen.',
    then: { from: P.sophie, text: 'Danke, dann lege ich sie ab.', delay: 30_000 },
  },
  {
    room: ROOMS.it,
    from: P.tim,
    text: 'Der Kartenleser am Empfang hängt manchmal – kennt das jemand?',
    then: { from: P.mehmet, text: 'Kurz abstecken und wieder anstecken hilft meistens. Ich tausche ihn nächste Woche aus.', delay: 35_000, reply: true },
  },
  { room: ROOMS.it, from: P.mehmet, text: 'Kleiner Hinweis: Bitte keine fremden USB-Sticks an die Praxisrechner anschließen. Danke! 🙏' },
  {
    room: ROOMS.aerzte,
    from: P.anna,
    text: 'Jonas, hast du nachher fünf Minuten? Ich hätte eine Frage zu einem Befund.',
    then: { from: P.jonas, text: 'Klar, komm einfach rüber.', delay: 40_000 },
  },
  { room: ROOMS.dmLea, from: P.lea, text: 'Kannst du mir nachher kurz beim Dienstplan helfen? Am Freitag ist noch eine Lücke.' },
  { room: ROOMS.dmMehmet, from: P.mehmet, text: 'Die neue Firewall-Regel ist aktiv. Falls irgendwo etwas hakt, sag einfach Bescheid.' },
  { room: ROOMS.dmAnna, from: P.anna, text: 'Denkst du bitte an die Unterlagen für die Steuerberatung? Danke!' },
  { room: ROOMS.voice, from: P.lea, text: 'Ich bin kurz im Sprachkanal, falls jemand etwas besprechen möchte.' },
];

const AWAY_STATUS = ['In der Mittagspause', 'Im Termin', 'Kurz weg'];
const BUSY_STATUS = ['In der Sprechstunde', 'Im Patientengespräch', 'Konzentriert bei der Abrechnung'];

/* ── Simulation ─────────────────────────────────────────────────────────── */

class Simulation {
  private busy = new Set<string>();
  private lastReply = new Map<string, string>();
  private greeted = new Set<string>();
  private deck: Chatter[] = [];
  private chatterLeft = 14;
  private crypto: SimCrypto | null = null;
  private stopped = false;
  /** Sitzungen, in denen schon eine Bildschirmfreigabe vorgeführt wurde */
  private shownScreens = new Set<string>();

  constructor(private s: DemoServer) {}

  /** Ein anderer Tab hat die Demo übernommen: nichts mehr tun */
  stop() {
    this.stopped = true;
  }

  start() {
    // Eigene Geräte mit echten Schlüsseln; der erste Sync wartet, bis der Beispielverlauf verschlüsselt ist
    const crypto = new SimCrypto(this.s);
    const people = Object.values(this.s.d.users)
      .filter((u) => u.id !== ME && !u.deactivated)
      .map((u) => u.id);
    const started = crypto.start(people).then(
      () => {
        this.crypto = crypto;
      },
      (err) => console.warn('Demo: Verschlüsselung nicht verfügbar', err),
    );
    this.s.beforeSync = () => started.then(() => (this.crypto ? this.crypto.ready() : undefined));
    this.s.onEvent((room, ev) => !this.stopped && this.onEvent(room, ev));
    this.keepCallsAlive(true);
    setInterval(() => !this.stopped && this.keepCallsAlive(false), 60_000);
    this.after(rnd(25_000, 45_000), () => this.chatter());
    this.after(rnd(60_000, 120_000), () => this.presence());
    this.after(rnd(90_000, 160_000), () => this.voiceChurn());
  }

  private after(ms: number, fn: () => void) {
    setTimeout(() => {
      if (this.stopped) return;
      try {
        fn();
      } catch (err) {
        console.warn('Demo-Simulation:', err);
      }
    }, ms);
  }

  private firstName(userId: string) {
    const name = this.s.displayName(userId).replace(/^(Dr\.|Prof\.)\s+/, '');
    return name.split(/\s+/)[0] ?? name;
  }

  private active(userId: string) {
    const u = this.s.user(userId);
    return !!u && !u.deactivated && u.presence !== 'offline';
  }

  private others(room: RoomRec) {
    return this.s.joined(room).filter((id) => id !== ME && this.s.user(id) && !this.s.user(id)!.deactivated);
  }

  private isDm(room: RoomRec) {
    return this.s.isDirectForMe(room.id) && this.s.joined(room).length <= 2;
  }

  private valid(room: RoomRec, userId: string) {
    return !room.deleted && this.s.membership(room, userId) === 'join';
  }

  private seqOf(room: RoomRec, eventId: string) {
    return room.events.find((e) => e.event_id === eventId)?.seq ?? 0;
  }

  /** Lesebestätigung nur nach vorne verschieben; sind sie im Raum aus, bleibt sie privat (für Max unsichtbar). */
  private readUpTo(room: RoomRec, userId: string, ev: StoredEvent) {
    const current = room.receipts[userId];
    if (current && this.seqOf(room, current.eventId) >= ev.seq) return;
    this.s.setReceipt(room, userId, ev.event_id, Date.now(), this.s.receiptsOff(room));
  }

  private othersRead(room: RoomRec, ev: StoredEvent, except: string[] = []) {
    for (const id of this.others(room)) {
      if (except.includes(id) || id === ev.sender) continue;
      const u = this.s.user(id)!;
      if (u.presence === 'offline') continue;
      const delay = u.presence === 'online' ? rnd(1_500, 9_000) : rnd(20_000, 60_000);
      this.after(delay, () => this.valid(room, id) && this.readUpTo(room, id, ev));
    }
  }

  /** Senden; in verschlüsselten Räumen vorher mit dem Gerät der Person verschlüsseln. */
  private async post(room: RoomRec, userId: string, content: Json, type = 'm.room.message'): Promise<StoredEvent | null> {
    if (!this.s.isEncrypted(room)) return this.s.sendMessage(room, userId, content, { type });
    try {
      if (!this.crypto?.has(userId)) throw new Error('kein Gerät');
      const encrypted = await this.crypto.encrypt(room, userId, type, content);
      if (!this.valid(room, userId)) return null;
      return this.s.sendMessage(room, userId, encrypted, { type: 'm.room.encrypted' });
    } catch (err) {
      console.warn('Demo: Nachricht nicht verschlüsselt', err);
      this.s.setTyping(room, userId, false);
      return null;
    }
  }

  /** Tippen anzeigen und danach senden */
  private typeAndSend(room: RoomRec, userId: string, text: string, replyTo?: StoredEvent, done?: (ev: StoredEvent) => void) {
    if (!this.valid(room, userId)) return;
    this.s.setTyping(room, userId, true, 15_000);
    this.after(Math.min(5_000, Math.max(1_400, text.length * 40)), () => {
      if (!this.valid(room, userId)) {
        this.s.setTyping(room, userId, false);
        return;
      }
      const content = textContent(text);
      if (replyTo) content['m.relates_to'] = { 'm.in_reply_to': { event_id: replyTo.event_id } };
      void this.post(room, userId, content).then((ev) => {
        if (!ev) return;
        this.othersRead(room, ev);
        done?.(ev);
      });
    });
  }

  /* ── Reaktionen auf das, was Max tut ──────────────────────────────── */

  private onEvent(room: RoomRec, ev: StoredEvent) {
    if (room.deleted || ev.sender !== ME) return;
    if (ev.type === 'm.room.member' && ev.content.membership === 'invite' && ev.state_key && ev.state_key !== ME) {
      this.acceptInvite(room, ev.state_key);
    } else if (ev.type === CALL_MEMBER && ev.state_key === ME && typeof ev.content.session_id === 'string') {
      this.joinMeInCall(room);
      this.screenshare(room, ev.content.session_id, ev.content.screenshare === true);
    } else if (isPollStart(ev)) {
      this.pollVotes(room, ev);
    } else if (ev.type === 'm.room.message' && !isEditEvent(ev)) {
      this.answer(room, ev);
    } else if (ev.type === 'm.room.encrypted' && !isEditEvent(ev)) {
      // Lesen können die anderen nur mit dem Raumschlüssel, den Max' Gerät an ihre Geräte verteilt hat
      const crypto = this.crypto;
      if (!crypto) this.othersRead(room, ev);
      else
        void crypto.decrypt(room, ev).then((clear) => {
          if (!clear) this.othersRead(room, ev);
          else if (isPollStart(clear)) this.pollVotes(room, clear);
          else if (clear.type === 'm.room.message') this.answer(room, clear);
        });
    }
  }

  /** Umfrage von Max: die anderen stimmen nach und nach ab (mit der Stimme, die sie schon sehen, etwas wahrscheinlicher). */
  private pollVotes(room: RoomRec, ev: StoredEvent) {
    const poll = parsePoll(ev.content);
    if (!poll) return;
    this.othersRead(room, ev);
    const voters = this.others(room).filter((id) => this.active(id) && chance(0.85));
    const favourite = pick(poll.answers)!.id;
    for (const userId of voters) {
      this.after(rnd(3_000, 45_000), () => {
        if (!this.valid(room, userId)) return;
        let answers: string[];
        if (poll.maxSelections > 1) {
          answers = poll.answers.filter(() => chance(0.4)).map((a) => a.id).slice(0, poll.maxSelections);
          if (!answers.length) answers = [favourite];
        } else {
          answers = [chance(0.5) ? favourite : pick(poll.answers)!.id];
        }
        this.readUpTo(room, userId, ev);
        void this.post(room, userId, { 'm.relates_to': { rel_type: 'm.reference', event_id: ev.event_id }, [POLL_RESPONSE]: { answers } }, POLL_RESPONSE);
      });
    }
  }

  private acceptInvite(room: RoomRec, userId: string) {
    const u = this.s.user(userId);
    if (!u || u.deactivated) return;
    this.after(rnd(900, 2_400), () => {
      if (room.deleted || this.s.membership(room, userId) !== 'invite') return;
      this.s.setMembership(room, userId, 'join', userId);
      if (!this.isDm(room) && !this.greeted.has(room.id) && chance(0.6)) {
        this.greeted.add(room.id);
        this.after(rnd(2_500, 5_000), () => this.typeAndSend(room, userId, pick(GREETINGS)!));
      }
    });
  }

  private answer(room: RoomRec, ev: StoredEvent) {
    const others = this.others(room);
    if (!others.length) return; // Notizen oder allein im Raum
    this.othersRead(room, ev);
    const text = String(ev.content.body ?? '').toLowerCase();
    const dm = this.isDm(room);
    const mentions = (ev.content['m.mentions'] as { user_ids?: string[] } | undefined)?.user_ids ?? [];
    const mentioned = others.filter((id) => mentions.includes(id) || text.includes(this.firstName(id).toLowerCase()));
    let responder: string | undefined;
    if (dm) responder = others[0];
    else if (mentioned.length) responder = mentioned[0];
    else if (chance(0.5)) responder = pick(others.filter((id) => this.s.user(id)?.presence === 'online'));
    if (responder && this.active(responder) && !this.busy.has(room.id)) this.reply(room, responder, ev, dm);
    if (!dm && chance(0.35)) {
      const reactor = pick(others.filter((id) => id !== responder && this.active(id)));
      if (reactor) this.after(rnd(2_500, 7_000), () => this.valid(room, reactor) && this.s.react(room, reactor, ev.event_id, reactionFor(text)));
    }
  }

  private reply(room: RoomRec, userId: string, ev: StoredEvent, dm: boolean) {
    this.busy.add(room.id);
    const text = this.compose(room, userId, ev);
    this.after(rnd(1_500, 3_500), () => {
      if (!this.valid(room, userId)) {
        this.busy.delete(room.id);
        return;
      }
      this.readUpTo(room, userId, ev);
      this.typeAndSend(room, userId, text, !dm && chance(0.35) ? ev : undefined, () => this.busy.delete(room.id));
      this.after(8_000, () => this.busy.delete(room.id));
    });
  }

  private compose(room: RoomRec, userId: string, ev: StoredEvent) {
    const msgtype = String(ev.content.msgtype ?? '');
    const text = String(ev.content.body ?? '').toLowerCase();
    const persona = PERSONAS[userId] ?? { generic: [], question: [] };
    const question = text.includes('?');
    const topical = !!persona.topics?.test(text) && !!persona.topicReplies;
    const call = /(sprachkanal|besprechung|call|telefonieren)/.test(text);
    let pool: string[];
    if (msgtype === 'm.image') pool = REPLIES.image;
    else if (msgtype === 'm.file' || msgtype === 'm.video' || msgtype === 'm.audio') pool = REPLIES.file;
    else if (msgtype === 'm.emote') pool = REPLIES.emote;
    else if (question) {
      // Fragen zuerst beantworten, auch wenn sie mit „Danke“ oder „Hallo“ beginnen
      if (topical) pool = persona.topicReplies!;
      else if (/(termin|kalender|morgen|heute|nachher|uhr\b|woche|zeit)/.test(text)) pool = REPLIES.schedule;
      else if (call) pool = REPLIES.call;
      else pool = [...REPLIES.question, ...persona.question];
    } else if (/\b(danke|vielen dank|merci|thx)\b/.test(text)) pool = REPLIES.thanks;
    else if (/^(hallo|hi|hey|moin|servus|guten (morgen|tag|abend))\b/.test(text)) pool = REPLIES.hello;
    else if (topical) pool = persona.topicReplies!;
    else if (call) pool = REPLIES.call;
    else pool = [...REPLIES.generic, ...persona.generic];
    const last = this.lastReply.get(room.id);
    const choice = pick(pool.filter((p) => p !== last)) ?? pool[0];
    this.lastReply.set(room.id, choice);
    return choice.replace('{name}', this.firstName(ME));
  }

  /* ── Hintergrundgeschehen ─────────────────────────────────────────── */

  private chatter() {
    if (this.chatterLeft <= 0) return;
    if (document.visibilityState !== 'visible') {
      this.after(10_000, () => this.chatter());
      return;
    }
    if (!this.deck.length) this.deck = [...CHATTER].sort(() => Math.random() - 0.5);
    const item = this.deck.pop()!;
    const room = this.s.d.rooms[item.room];
    const said = !!room?.events.some((e) => e.content.body === item.text) || !!this.s.d.simSaid?.includes(item.text);
    if (room && !said && !room.deleted && this.s.membership(room, ME) === 'join' && this.valid(room, item.from.id) && this.active(item.from.id)) {
      this.chatterLeft -= 1;
      (this.s.d.simSaid ??= []).push(item.text);
      this.typeAndSend(room, item.from.id, item.text, undefined, (ev) => {
        const then = item.then;
        if (!then || !this.active(then.from.id)) return;
        this.after(then.delay, () => this.typeAndSend(room, then.from.id, then.text, then.reply ? ev : undefined));
      });
    }
    this.after(rnd(50_000, 110_000), () => this.chatter());
  }

  private presence() {
    const candidates = Object.values(this.s.d.users).filter((u) => u.id !== ME && !u.deactivated);
    const u = pick(candidates);
    if (u) {
      if (u.presence !== 'online') this.s.setPresence(u.id, 'online', u.homeStatus);
      else if (chance(0.35)) this.s.setPresence(u.id, 'busy', pick(BUSY_STATUS));
      else this.s.setPresence(u.id, 'unavailable', chance(0.6) ? pick(AWAY_STATUS) : u.statusMsg);
    }
    this.after(rnd(80_000, 160_000), () => this.presence());
  }

  /* ── Sprachkanal ──────────────────────────────────────────────────── */

  private voiceRooms() {
    return Object.values(this.s.d.rooms).filter((r) => !r.deleted && r.state[VOICE_MARKER]?.['']?.content.type === 'voice');
  }

  private inCall(room: RoomRec, userId: string) {
    const c = room.state[CALL_MEMBER]?.[userId]?.content;
    return !!c && typeof c.session_id === 'string' && Number(c.expires_ts) > Date.now() && this.s.membership(room, userId) === 'join';
  }

  private participants(room: RoomRec) {
    return this.others(room).filter((id) => this.inCall(room, id));
  }

  private callJoin(room: RoomRec, userId: string) {
    const now = Date.now();
    this.s.addEvent(room, {
      type: CALL_MEMBER,
      state_key: userId,
      sender: userId,
      content: {
        device_id: `DEMO-${userId.slice(1, 4).toUpperCase()}`,
        session_id: randomId(16),
        joined_ts: now,
        expires_ts: now + CALL_TTL,
        muted: chance(0.25),
      },
    });
  }

  private callLeave(room: RoomRec, userId: string) {
    this.s.addEvent(room, { type: CALL_MEMBER, state_key: userId, sender: userId, content: {} });
  }

  /** Teilnahme der Simulierten verlängern; beim Start den Kanal bei Bedarf wieder beleben. */
  private keepCallsAlive(initial: boolean) {
    for (const room of this.voiceRooms()) {
      for (const id of this.others(room)) {
        let c = room.state[CALL_MEMBER]?.[id]?.content;
        if (!c || typeof c.session_id !== 'string') continue;
        // Eine Bildschirmfreigabe vom letzten Besuch läuft nicht weiter (ihr Ende-Zeitgeber ist weg)
        if (initial && c.screenshare) {
          this.updateCall(room, id, { screenshare: false });
          c = room.state[CALL_MEMBER]?.[id]?.content ?? c;
        }
        if (Number(c.expires_ts) < Date.now() + 30 * 60_000) {
          if (!this.active(id)) this.callLeave(room, id);
          else this.s.addEvent(room, { type: CALL_MEMBER, state_key: id, sender: id, content: { ...c, expires_ts: Date.now() + CALL_TTL } });
        }
      }
      if (initial && room.id === ROOMS.voice && this.participants(room).length === 0) {
        const pool = this.others(room).filter((id) => this.s.user(id)?.presence === 'online');
        for (const id of pool.sort(() => Math.random() - 0.5).slice(0, 2)) this.callJoin(room, id);
      }
    }
  }

  private joinMeInCall(room: RoomRec) {
    if (this.participants(room).length > 0) return;
    this.after(rnd(3_000, 6_000), () => {
      if (this.participants(room).length > 0 || !this.inCall(room, ME)) return;
      const id = pick(this.others(room).filter((x) => this.s.user(x)?.presence === 'online'));
      if (id) this.callJoin(room, id);
    });
  }

  /** Nach Max' Beitritt zeigt jemand eine Weile seinen Bildschirm; teilt Max selbst, kommt eine Rückmeldung im Chat. */
  private screenshare(room: RoomRec, session: string, maxSharing: boolean) {
    if (maxSharing && !this.shownScreens.has(`max:${session}`)) {
      this.shownScreens.add(`max:${session}`);
      this.after(rnd(2_500, 4_500), () => {
        const id = pick(this.participants(room));
        if (id && this.inCall(room, ME)) this.typeAndSend(room, id, pick(['Ich sehe deinen Bildschirm.', 'Bild ist da, gut lesbar.', 'Sehe alles, danke!'])!);
      });
    }
    if (this.shownScreens.has(session)) return;
    this.shownScreens.add(session);
    this.after(rnd(9_000, 15_000), () => {
      if (!this.inCall(room, ME)) return;
      const inside = this.participants(room);
      if (inside.some((id) => room.state[CALL_MEMBER]?.[id]?.content.screenshare)) return;
      const id = pick(inside);
      if (!id) return;
      this.updateCall(room, id, { screenshare: true });
      this.after(rnd(70_000, 120_000), () => this.inCall(room, id) && this.updateCall(room, id, { screenshare: false }));
    });
  }

  private updateCall(room: RoomRec, userId: string, patch: { screenshare: boolean }) {
    const c = room.state[CALL_MEMBER]?.[userId]?.content;
    if (!c || typeof c.session_id !== 'string') return;
    const content = { ...c };
    if (patch.screenshare) content.screenshare = true;
    else delete content.screenshare;
    this.s.addEvent(room, { type: CALL_MEMBER, state_key: userId, sender: userId, content });
  }

  private voiceChurn() {
    for (const room of this.voiceRooms()) {
      const inside = this.participants(room);
      const outside = this.others(room).filter((id) => !inside.includes(id) && this.s.user(id)?.presence === 'online');
      const meInside = this.inCall(room, ME);
      const join = inside.length <= 1 ? true : inside.length >= 3 ? false : chance(0.5);
      if (join) {
        const id = pick(outside);
        if (id) this.callJoin(room, id);
      } else if (!(meInside && inside.length <= 1)) {
        const id = pick(inside);
        if (id) this.callLeave(room, id);
      }
    }
    this.after(rnd(100_000, 200_000), () => this.voiceChurn());
  }
}

function reactionFor(text: string) {
  if (/(haha|lol|😂|😄|witzig|lustig)/.test(text)) return '😂';
  if (/(danke|super|toll|klasse|geschafft|erledigt|fertig|geburtstag)/.test(text)) return pick(['🎉', '❤️', '👍'])!;
  if (/(leider|schade|krank|ausfall)/.test(text)) return '😢';
  return '👍';
}

/** Startet die Simulation; zurück kommt eine Funktion zum Anhalten. */
export function startSimulation(server: DemoServer): () => void {
  const sim = new Simulation(server);
  sim.start();
  return () => sim.stop();
}

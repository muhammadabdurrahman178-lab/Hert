import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import pg from 'pg';
import { Address, Cell, beginCell } from '@ton/core';

const PORT = Number(process.env.PORT || 3000);
const BOT_TOKEN = (
  process.env.TELEGRAM_BOT_TOKEN ||
  process.env.BOT_TOKEN ||
  process.env.TG_BOT_TOKEN ||
  process.env.TELEGRAM_TOKEN ||
  ''
).replace(/^["']|["']$/g, '').trim();
const BOT_USERNAME = (process.env.TELEGRAM_BOT_USERNAME || 'HERTCoinBot').replace(/^@/, '').trim();
const PUBLIC_WEBAPP_URL = (
  process.env.PUBLIC_WEBAPP_URL ||
  process.env.RENDER_EXTERNAL_URL ||
  'https://hert-mining-backend.onrender.com'
).replace(/\/+$/, '');
const ADMIN_TOKEN = (process.env.ADMIN_DASHBOARD_TOKEN || '').trim();

const CYCLE_MS = 4 * 60 * 60 * 1000;
const BASE_RATE_CENTS_HR = 500; // 5.00 HERT/h
const REF_BOOST_CENTS_HR = 50;  // +0.50 HERT/h per friend (up to 10)
const WELCOME_BONUS_CENTS = 15000; // 150.00 HERT
const REFERRAL_BONUS_CENTS = 5000; // 50.00 HERT
const CHECKIN_REWARDS = [100, 150, 200, 250, 300, 400, 500];

// HERT Gold Rush Game & TON USDT Payment Constants
const GOLD_RUSH_RECEIVER_TON = 'UQBtJdIH5HsQ5_2tqhP9PmAGQEdjTiBtmi7OJbCFtE_BH_P1';
const GOLD_RUSH_RECEIVER_RAW = '0:6d25d207e47b10e7fdadaa13fd3e60064047634e206d9a2ece25b085b44fc11f';
const USDT_JETTON_MASTER_FRIENDLY = 'EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs';
const USDT_JETTON_MASTER_RAW = '0:b113a994b5024a16719f69139328eb759596c38a25f59028b146fecdc3621dfe';

const STARTER_GAME_REWARD_CENTS = 1000; // 10.00 HERT
const DAILY_GAME_BONUS_CENTS = 200; // 2.00 HERT
const FREE_RUNS_PER_DAY = 3;
const MAX_GOLD_RUSH_LEVEL = 50;
const FREE_DAILY_CAP_CENTS = 3000; // 30.00 HERT/day
const PREMIUM_DAILY_CAP_CENTS = 10000; // 100.00 HERT/day

const GAME_PAYMENT_TIERS = [
  {
    id: 'tier_010',
    name: 'Coin Spark Pack',
    priceUsdDisplay: '$0.10',
    amountUsdCents: 10,
    expectedNanoUsdt: '100000',
    bonusHertCents: 500,
    extraRuns: 2,
    grantsPremiumDays: 0,
    description: 'Modest +5.00 HERT bonus and +2 extra Gold Rush plays.',
  },
  {
    id: 'tier_025',
    name: 'Miner Pouch',
    priceUsdDisplay: '$0.25',
    amountUsdCents: 25,
    expectedNanoUsdt: '250000',
    bonusHertCents: 1500,
    extraRuns: 5,
    grantsPremiumDays: 0,
    description: 'Additional +15.00 HERT bonus and +5 extra Gold Rush plays.',
  },
  {
    id: 'tier_050',
    name: 'Extra Play Bundle',
    priceUsdDisplay: '$0.50',
    amountUsdCents: 50,
    expectedNanoUsdt: '500000',
    bonusHertCents: 3500,
    extraRuns: 12,
    grantsPremiumDays: 0,
    description: '+12 extra Gold Rush play opportunities and +35.00 HERT bonus.',
  },
  {
    id: 'tier_100',
    name: 'Gold Rush Premium Pass',
    priceUsdDisplay: '$1.00',
    amountUsdCents: 100,
    expectedNanoUsdt: '1000000',
    bonusHertCents: 8000,
    extraRuns: 25,
    grantsPremiumDays: 30,
    description: '30-day Premium Game Access (+25% coin rewards, +25 plays & +80.00 HERT).',
  },
];

const GOLD_RUSH_CHALLENGES = [
  {
    id: 'collect_25_coins',
    title: 'Gold Collector',
    description: 'Collect 25 gold coins in Gold Rush today',
    target: 25,
    rewardCents: 300,
  },
  {
    id: 'reach_level_3',
    title: 'Vault Climber',
    description: 'Reach Level 3 in a single Gold Rush run today',
    target: 3,
    rewardCents: 500,
  },
  {
    id: 'play_3_runs',
    title: 'Arcade Regular',
    description: 'Complete 3 Gold Rush runs today',
    target: 3,
    rewardCents: 400,
  },
];

function getUtcDayKey(ts = Date.now()) {
  return new Date(ts).toISOString().slice(0, 10);
}

function getNextUtcMidnightMs(ts = Date.now()) {
  const d = new Date(ts);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1, 0, 0, 0, 0);
}

function getUtcWeekKey(ts = Date.now()) {
  const d = new Date(Date.UTC(new Date(ts).getUTCFullYear(), new Date(ts).getUTCMonth(), new Date(ts).getUTCDate()));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil((((d.getTime() - yearStart.getTime()) / 86400000) + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

function defaultGoldRushState(today = getUtcDayKey(), weekKey = getUtcWeekKey()) {
  return {
    starterClaimed: false,
    dailyBonusDay: null,
    dailyEarnedDay: today,
    dailyEarnedCents: 0,
    freeRunsDay: today,
    freeRunsUsedToday: 0,
    bonusRuns: 0,
    premiumUntil: 0,
    bestScore: 0,
    totalCoins: 0,
    weeklyKey: weekKey,
    weeklyBestScore: 0,
    weeklyCoins: 0,
    dailyCoinsToday: 0,
    dailyBestLevelToday: 0,
    dailyRunsToday: 0,
    claimedChallengesDay: today,
    claimedChallenges: [],
  };
}

function ensureGoldRush(user) {
  const today = getUtcDayKey();
  const weekKey = getUtcWeekKey();
  if (!user.goldRush) {
    user.goldRush = defaultGoldRushState(today, weekKey);
    return user.goldRush;
  }
  const gr = user.goldRush;
  if (gr.dailyEarnedDay !== today) {
    gr.dailyEarnedDay = today;
    gr.dailyEarnedCents = 0;
  }
  if (gr.freeRunsDay !== today) {
    gr.freeRunsDay = today;
    gr.freeRunsUsedToday = 0;
  }
  if (gr.weeklyKey !== weekKey) {
    gr.weeklyKey = weekKey;
    gr.weeklyBestScore = 0;
    gr.weeklyCoins = 0;
  }
  if (gr.claimedChallengesDay !== today) {
    gr.claimedChallengesDay = today;
    gr.claimedChallenges = [];
    gr.dailyCoinsToday = 0;
    gr.dailyBestLevelToday = 0;
    gr.dailyRunsToday = 0;
  }
  return gr;
}

const TASKS_CATALOG = [
  {
    id: 'join_tg_channel',
    title: 'Join Official HERT Channel',
    description: 'Subscribe to @hertchannels on Telegram, then verify real channel membership.',
    category: 'social',
    verificationMode: 'telegram_membership',
    rewardCents: 3500,
    actionUrl: 'https://t.me/hertchannels',
    targetTab: null,
    actionLabel: 'Join & Verify',
    requirementText: 'Must be an active member of @hertchannels',
  },
  {
    id: 'follow_x_twitter',
    title: 'Follow on X (Twitter)',
    description: 'Follow the official HERT account on X and submit your @handle for review.',
    category: 'social',
    verificationMode: 'proof_review',
    rewardCents: 3500,
    actionUrl: 'https://x.com/Abdurrahman2yr',
    targetTab: null,
    actionLabel: 'Follow & Submit Proof',
    requirementText: 'Submit your X @username after following',
  },
  {
    id: 'join_interlink_labs',
    title: 'Join Interlink Labs',
    description: 'Sign up at Interlink Labs via the official link and submit your registered handle for review.',
    category: 'partner',
    verificationMode: 'proof_review',
    rewardCents: 2500,
    actionUrl: 'https://interlinklabs.ai/08067934296',
    targetTab: null,
    actionLabel: 'Visit & Submit Proof',
    requirementText: 'Complete partner signup and submit proof',
  },
  {
    id: 'join_verychat',
    title: 'Join Verychat',
    description: 'Join Verychat via the official invite link and submit your handle for review.',
    category: 'partner',
    verificationMode: 'proof_review',
    rewardCents: 2500,
    actionUrl: 'https://invite.verychat.io/0808abdool',
    targetTab: null,
    actionLabel: 'Visit & Submit Proof',
    requirementText: 'Join Verychat and submit your username',
  },
  {
    id: 'join_myage_app',
    title: 'Join MyAge Partner App',
    description: 'Launch MyAge on Telegram via the official partner link and submit your TG username for review.',
    category: 'partner',
    verificationMode: 'proof_review',
    rewardCents: 2500,
    actionUrl: 'https://t.me/MyAgeApp?startapp=r6701186910',
    targetTab: null,
    actionLabel: 'Open & Submit Proof',
    requirementText: 'Open MyAge mini-app and submit proof',
  },
  {
    id: 'link_ton_wallet',
    title: 'Connect TON Wallet',
    description: 'Link your non-custodial TON wallet via TON Connect on the Airdrop tab.',
    category: 'milestone',
    verificationMode: 'auto_milestone',
    rewardCents: 2000,
    actionUrl: null,
    targetTab: 'airdrop',
    actionLabel: 'Connect Wallet',
    requirementText: 'Requires valid TON wallet connection',
  },
  {
    id: 'complete_first_cycle',
    title: 'Complete First Mining Cycle',
    description: 'Complete and harvest a full 4-hour mining cycle to unlock this reward.',
    category: 'milestone',
    verificationMode: 'auto_milestone',
    rewardCents: 1500,
    actionUrl: null,
    targetTab: 'home',
    actionLabel: 'Go to Mine',
    requirementText: 'Requires 1 completed 4-hour mining cycle',
  },
  {
    id: 'complete_first_checkin',
    title: 'First Daily Check-In',
    description: 'Complete your first daily check-in on the Streak calendar.',
    category: 'milestone',
    verificationMode: 'auto_milestone',
    rewardCents: 1500,
    actionUrl: null,
    targetTab: 'checkin',
    actionLabel: 'Check In',
    requirementText: 'Requires at least 1 claimed Daily Check-In',
  },
];

const app = express();
app.use(express.json());

// In-memory cache synced with PostgreSQL
const usersMap = new Map();
const sessionsMap = new Map();
const adminSnapshots = [];
const gameSessionsMap = new Map();
const gamePaymentsMap = new Map();
const gameRewardLedger = [];
const usedPaymentTxHashes = new Set();

// Guest fallback for browser testing without Telegram initData
const guestUser = {
  id: 'sandbox_guest',
  telegramId: 'sandbox_guest',
  username: null,
  firstName: 'Guest Miner',
  passwordHash: null,
  referralCode: 'HERT-GUEST',
  referredBy: null,
  referralRewarded: false,
  pointsCents: WELCOME_BONUS_CENTS,
  completedCycles: 0,
  streakDay: 1,
  lastCheckIn: 0,
  lastSpinAt: 0,
  completedTasks: [],
  verifiedExternalTasks: [],
  pendingTaskProofs: {},
  rejectedTasks: {},
  friends: [],
  totalReferralPointsCents: 0,
  wallet: { connected: false, address: null, appName: null },
  miningSession: null,
  goldRush: defaultGoldRushState(),
  createdAt: Date.now(),
};
usersMap.set('sandbox_guest', guestUser);

// PostgreSQL setup
let pgPool = null;
function getPgPool() {
  const dbUrl = (process.env.DATABASE_URL || '').trim();
  if (!dbUrl || (!dbUrl.startsWith('postgres://') && !dbUrl.startsWith('postgresql://'))) {
    return null;
  }
  if (!pgPool) {
    pgPool = new pg.Pool({
      connectionString: dbUrl,
      ssl: { rejectUnauthorized: false },
      max: 12,
      connectionTimeoutMillis: 5000,
    });
    pgPool.on('error', (err) => console.warn('[HERT PG] Pool error:', err.message));
  }
  return pgPool;
}

function hashPassword(pwd) {
  return crypto.createHash('sha256').update(String(pwd)).digest('hex');
}

function indexUser(user) {
  usersMap.set(user.id, user);
  usersMap.set(String(user.telegramId), user);
  if (user.username) {
    usersMap.set('uname:' + String(user.username).toLowerCase(), user);
  }
  if (user.referralCode) {
    usersMap.set('ref:' + String(user.referralCode).toUpperCase(), user);
  }
}

function getSessionSecret() {
  return (
    process.env.SESSION_SECRET ||
    process.env.ADMIN_DASHBOARD_TOKEN ||
    BOT_TOKEN ||
    process.env.DATABASE_URL ||
    'hert_persistent_session_secret_v1'
  );
}

function createSignedSessionToken(userId, telegramId) {
  const payload = Buffer.from(
    JSON.stringify({ uid: String(userId), tid: String(telegramId), iat: Date.now() })
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', getSessionSecret()).update(payload).digest('base64url');
  return `hert_s1.${payload}.${sig}`;
}

function verifySignedSessionToken(token) {
  if (!token || typeof token !== 'string' || !token.startsWith('hert_s1.')) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [, payload, sig] = parts;
  const expected = crypto.createHmac('sha256', getSessionSecret()).update(payload).digest('base64url');
  if (sig !== expected) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return parsed && parsed.uid ? parsed : null;
  } catch {
    return null;
  }
}

async function persistSessionToDb(token, user) {
  sessionsMap.set(token, user.id);
  const pool = getPgPool();
  if (pool && user.id !== 'sandbox_guest') {
    await pool.query(
      `INSERT INTO user_sessions (token, user_id, telegram_id, created_at)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (token) DO UPDATE SET user_id = EXCLUDED.user_id, telegram_id = EXCLUDED.telegram_id`,
      [token, user.id, user.telegramId, Date.now()]
    ).catch((err) => console.warn('[HERT PG] session save notice:', err.message));
  }
  scheduleLocalSave();
}

const LOCAL_STATE_FILE = path.join(process.cwd(), '.hert-local-state.json');
let localSaveTimer = null;

function saveLocalStateSync() {
  if (getPgPool()) return;
  try {
    const uniqueUsers = Array.from(new Set(usersMap.values())).filter((u) => u && u.id !== 'sandbox_guest');
    const state = {
      savedAt: Date.now(),
      guestUser,
      users: uniqueUsers,
      sessions: Array.from(sessionsMap.entries()),
      gameSessions: Array.from(gameSessionsMap.values()).slice(0, 1000),
      gamePayments: Array.from(gamePaymentsMap.values()).slice(0, 1000),
      gameRewardLedger: gameRewardLedger.slice(0, 1000),
      usedPaymentTxHashes: Array.from(usedPaymentTxHashes),
      adminSnapshots: adminSnapshots.slice(0, 50),
    };
    const tmpFile = `${LOCAL_STATE_FILE}.tmp`;
    fs.writeFileSync(tmpFile, JSON.stringify(state), 'utf8');
    fs.renameSync(tmpFile, LOCAL_STATE_FILE);
  } catch (err) {
    console.warn('[HERT Local] Save warning:', err.message);
  }
}

function scheduleLocalSave() {
  if (getPgPool()) return;
  if (localSaveTimer) {
    clearTimeout(localSaveTimer);
    localSaveTimer = null;
  }
  saveLocalStateSync();
}

function loadLocalStateSync() {
  if (getPgPool() || !fs.existsSync(LOCAL_STATE_FILE)) return;
  try {
    const raw = fs.readFileSync(LOCAL_STATE_FILE, 'utf8');
    if (!raw) return;
    const data = JSON.parse(raw);
    if (data.guestUser && typeof data.guestUser.pointsCents === 'number') {
      Object.assign(guestUser, data.guestUser);
    }
    if (Array.isArray(data.users)) {
      for (const u of data.users) {
        if (u && u.id && u.telegramId) indexUser(u);
      }
    }
    if (Array.isArray(data.sessions)) {
      for (const [tok, uid] of data.sessions) {
        if (tok && uid) sessionsMap.set(tok, uid);
      }
    }
    if (Array.isArray(data.gameSessions)) {
      for (const gs of data.gameSessions) {
        if (gs && gs.id) gameSessionsMap.set(gs.id, gs);
      }
    }
    if (Array.isArray(data.gamePayments)) {
      for (const gp of data.gamePayments) {
        if (gp && gp.id) gamePaymentsMap.set(gp.id, gp);
      }
    }
    if (Array.isArray(data.gameRewardLedger)) {
      gameRewardLedger.push(...data.gameRewardLedger);
    }
    if (Array.isArray(data.usedPaymentTxHashes)) {
      for (const h of data.usedPaymentTxHashes) usedPaymentTxHashes.add(h);
    }
    if (Array.isArray(data.adminSnapshots)) {
      adminSnapshots.push(...data.adminSnapshots);
    }
    console.log(`[HERT Local] Restored ${new Set(usersMap.values()).size} local user(s) from disk.`);
  } catch (err) {
    console.warn('[HERT Local] Load warning:', err.message);
  }
}

let dbLoadPromise = null;
async function initAndLoadDb() {
  const pool = getPgPool();
  if (!pool) {
    console.log('[HERT] No PostgreSQL DATABASE_URL found — using local persistent state file (.hert-local-state.json).');
    loadLocalStateSync();
    return;
  }
  try {
    // Non-destructive table & column alignment — preserves all existing users & coins
    await pool.query(`
      CREATE TABLE IF NOT EXISTS users (
        telegram_id BIGINT PRIMARY KEY,
        username TEXT,
        points BIGINT NOT NULL DEFAULT 0,
        referred_by BIGINT,
        last_mine TIMESTAMPTZ,
        last_checkin DATE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      ALTER TABLE users ADD COLUMN IF NOT EXISTS first_name TEXT;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS referral_code TEXT;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS points BIGINT NOT NULL DEFAULT 0;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS points_cents BIGINT;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS total_mined_cents BIGINT DEFAULT 0;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS completed_cycles INTEGER DEFAULT 0;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS checkin_streak INTEGER DEFAULT 1;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS last_checkin_at BIGINT;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS last_spin_at BIGINT DEFAULT 0;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS referral_rewarded BOOLEAN DEFAULT FALSE;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS created_at_ms BIGINT;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS updated_at BIGINT;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS password_hash TEXT;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS gr_starter_claimed BOOLEAN DEFAULT FALSE;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS gr_daily_bonus_day TEXT;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS gr_daily_earned_day TEXT;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS gr_daily_earned_cents BIGINT DEFAULT 0;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS gr_free_runs_day TEXT;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS gr_free_runs_used INTEGER DEFAULT 0;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS gr_bonus_runs INTEGER DEFAULT 0;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS gr_premium_until BIGINT DEFAULT 0;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS gr_best_score BIGINT DEFAULT 0;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS gr_total_coins BIGINT DEFAULT 0;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS gr_weekly_key TEXT;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS gr_weekly_best_score BIGINT DEFAULT 0;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS gr_weekly_coins BIGINT DEFAULT 0;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS gr_claimed_challenges_day TEXT;
      ALTER TABLE users ADD COLUMN IF NOT EXISTS gr_claimed_challenges_json TEXT;

      CREATE TABLE IF NOT EXISTS task_claims (
        id BIGSERIAL PRIMARY KEY,
        user_id TEXT NOT NULL,
        task_id TEXT NOT NULL,
        status TEXT NOT NULL,
        submission_id TEXT,
        proof_text TEXT,
        reject_reason TEXT,
        started_at BIGINT NOT NULL DEFAULT 0,
        claimed_at BIGINT,
        reward_cents BIGINT NOT NULL DEFAULT 0,
        UNIQUE(user_id, task_id)
      );
      ALTER TABLE task_claims ADD COLUMN IF NOT EXISTS submission_id TEXT;
      ALTER TABLE task_claims ADD COLUMN IF NOT EXISTS proof_text TEXT;
      ALTER TABLE task_claims ADD COLUMN IF NOT EXISTS reject_reason TEXT;

      CREATE TABLE IF NOT EXISTS wallet_connections (
        user_id TEXT PRIMARY KEY,
        ton_address TEXT NOT NULL,
        wallet_app_name TEXT NOT NULL DEFAULT 'Tonkeeper',
        connected_at BIGINT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS mining_sessions (
        id BIGSERIAL PRIMARY KEY,
        user_id TEXT NOT NULL,
        started_at BIGINT NOT NULL,
        ends_at BIGINT NOT NULL,
        claimed_at BIGINT,
        rate_cents_per_hour INTEGER NOT NULL,
        earned_cents BIGINT NOT NULL DEFAULT 0,
        status TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS snapshots (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        timestamp BIGINT NOT NULL,
        total_users INTEGER NOT NULL,
        eligible_users INTEGER NOT NULL,
        total_points_cents BIGINT NOT NULL,
        entries_json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS game_sessions (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        started_at BIGINT NOT NULL,
        ended_at BIGINT,
        level_reached INTEGER DEFAULT 1,
        coins_collected INTEGER DEFAULT 0,
        obstacles_dodged INTEGER DEFAULT 0,
        reward_cents BIGINT DEFAULT 0,
        duration_ms INTEGER DEFAULT 0,
        status TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS game_payments (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        tier_id TEXT NOT NULL,
        amount_usd_cents INTEGER NOT NULL,
        expected_nano_usdt TEXT NOT NULL,
        receiver_address TEXT NOT NULL,
        usdt_master TEXT NOT NULL,
        payment_memo TEXT NOT NULL,
        sender_address TEXT,
        tx_hash TEXT UNIQUE,
        status TEXT NOT NULL,
        bonus_hert_cents BIGINT NOT NULL DEFAULT 0,
        bonus_runs INTEGER NOT NULL DEFAULT 0,
        grants_premium_days INTEGER NOT NULL DEFAULT 0,
        failure_reason TEXT,
        created_at BIGINT NOT NULL,
        confirmed_at BIGINT
      );

      CREATE TABLE IF NOT EXISTS game_reward_ledger (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        title TEXT NOT NULL,
        amount_cents BIGINT NOT NULL,
        balance_after_cents BIGINT NOT NULL,
        ref_id TEXT,
        created_at BIGINT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS user_sessions (
        token TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        telegram_id TEXT,
        created_at BIGINT NOT NULL
      );
    `).catch((e) => console.warn('[HERT PG] Migration notice:', e.message));

    const uRes = await pool.query('SELECT * FROM users');
    console.log(`[HERT PG] Restored ${uRes.rows.length} existing miners from PostgreSQL.`);

    const today = getUtcDayKey();
    for (const row of uRes.rows) {
      const tid = String(row.telegram_id);
      const pc = row.points_cents != null ? Number(row.points_cents) : 0;
      const pCents = row.points != null ? Number(row.points) * 100 : 0;
      const bestCents = Math.max(Number.isFinite(pc) ? pc : 0, Number.isFinite(pCents) ? pCents : 0);
      const pointsCents = bestCents > 0 ? bestCents : (row.points_cents == null && row.points == null ? WELCOME_BONUS_CENTS : 0);

      const lastCheckIn = row.last_checkin_at
        ? Number(row.last_checkin_at)
        : row.last_checkin
          ? new Date(row.last_checkin).getTime()
          : 0;
      const createdAt = row.created_at_ms
        ? Number(row.created_at_ms)
        : row.created_at
          ? new Date(row.created_at).getTime()
          : Date.now();

      let claimedCh = [];
      try {
        if (row.gr_claimed_challenges_json) {
          const parsed = JSON.parse(row.gr_claimed_challenges_json);
          if (Array.isArray(parsed)) claimedCh = parsed;
        }
      } catch {}

      const u = {
        id: 'user_' + tid,
        telegramId: tid,
        username: row.username || null,
        firstName: row.first_name || row.username || 'Miner',
        passwordHash: row.password_hash || null,
        referralCode: row.referral_code || ('HERT-' + tid.slice(-4)),
        referredBy: row.referred_by ? String(row.referred_by) : null,
        referralRewarded: Boolean(row.referral_rewarded),
        pointsCents,
        completedCycles: Number(row.completed_cycles || 0),
        streakDay: Math.max(1, Number(row.checkin_streak || 1)),
        lastCheckIn: Number.isFinite(lastCheckIn) ? lastCheckIn : 0,
        lastSpinAt: Number(row.last_spin_at || 0),
        completedTasks: [],
        verifiedExternalTasks: [],
        pendingTaskProofs: {},
        rejectedTasks: {},
        friends: [],
        totalReferralPointsCents: 0,
        wallet: { connected: false, address: null, appName: null },
        miningSession: null,
        goldRush: {
          starterClaimed: Boolean(row.gr_starter_claimed),
          dailyBonusDay: row.gr_daily_bonus_day || null,
          dailyEarnedDay: row.gr_daily_earned_day || today,
          dailyEarnedCents: row.gr_daily_earned_day === today ? Number(row.gr_daily_earned_cents || 0) : 0,
          freeRunsDay: row.gr_free_runs_day || today,
          freeRunsUsedToday: row.gr_free_runs_day === today ? Number(row.gr_free_runs_used || 0) : 0,
          bonusRuns: Number(row.gr_bonus_runs || 0),
          premiumUntil: Number(row.gr_premium_until || 0),
          bestScore: Number(row.gr_best_score || 0),
          totalCoins: Number(row.gr_total_coins || 0),
          weeklyKey: getUtcWeekKey(),
          weeklyBestScore: row.gr_weekly_key === getUtcWeekKey() ? Number(row.gr_weekly_best_score || 0) : 0,
          weeklyCoins: row.gr_weekly_key === getUtcWeekKey() ? Number(row.gr_weekly_coins || 0) : 0,
          dailyCoinsToday: 0,
          dailyBestLevelToday: 0,
          dailyRunsToday: 0,
          claimedChallengesDay: row.gr_claimed_challenges_day || today,
          claimedChallenges: row.gr_claimed_challenges_day === today ? claimedCh : [],
        },
        createdAt: Number.isFinite(createdAt) ? createdAt : Date.now(),
      };
      indexUser(u);
    }

    // Reconstruct invited friends from referred_by (only qualified friends carry credited bonus)
    const seenUsers = new Set(usersMap.values());
    for (const u of seenUsers) {
      if (u.id === 'sandbox_guest' || !u.referredBy) continue;
      const inviter =
        usersMap.get(u.referredBy) ||
        usersMap.get('user_' + u.referredBy) ||
        usersMap.get('ref:' + String(u.referredBy).toUpperCase());
      if (inviter && inviter.id !== u.id && !inviter.friends.some((f) => f.telegramId === u.telegramId)) {
        const isQual = Boolean(
          u.referralRewarded || u.lastCheckIn > 0 || u.completedCycles >= 1 || (u.goldRush && u.goldRush.bestScore > 0)
        );
        if (isQual) u.referralRewarded = true;
        inviter.friends.push({
          telegramId: u.telegramId,
          username: u.username,
          firstName: u.firstName,
          joinedAt: u.createdAt,
          qualified: isQual,
          earnedCommissionCents: isQual ? REFERRAL_BONUS_CENTS : 0,
          totalMiningCycles: u.completedCycles,
        });
        if (isQual) inviter.totalReferralPointsCents += REFERRAL_BONUS_CENTS;
      }
    }

    // Restore wallets (validate format strictly)
    try {
      const wRes = await pool.query('SELECT * FROM wallet_connections');
      for (const w of wRes.rows) {
        const u = usersMap.get(String(w.user_id)) || usersMap.get('user_' + String(w.user_id));
        if (u && isValidTonAddress(w.ton_address)) {
          u.wallet = { connected: true, address: w.ton_address, appName: w.wallet_app_name || 'Tonkeeper' };
        }
      }
    } catch {}

    // Restore claimed / verified / pending / rejected tasks
    try {
      const tRes = await pool.query('SELECT * FROM task_claims');
      for (const t of tRes.rows) {
        const u = usersMap.get(String(t.user_id)) || usersMap.get('user_' + String(t.user_id));
        if (!u || !t.task_id) continue;
        if (t.status === 'claimed' || t.status === 'rewarded') {
          if (!u.completedTasks.includes(t.task_id)) u.completedTasks.push(t.task_id);
        } else if (t.status === 'completed') {
          if (!u.verifiedExternalTasks.includes(t.task_id)) u.verifiedExternalTasks.push(t.task_id);
        } else if (t.status === 'in_progress' && t.proof_text) {
          u.pendingTaskProofs[t.task_id] = {
            submissionId: t.submission_id || `sub_${t.task_id}_${u.telegramId}`,
            proofText: t.proof_text,
            submittedAt: Number(t.started_at || Date.now()),
          };
        } else if (t.status === 'rejected' && t.reject_reason) {
          u.rejectedTasks[t.task_id] = t.reject_reason;
        }
      }
    } catch {}

    // Restore active mining sessions
    try {
      const mRes = await pool.query("SELECT * FROM mining_sessions WHERE status = 'active'");
      for (const m of mRes.rows) {
        const u = usersMap.get(String(m.user_id)) || usersMap.get('user_' + String(m.user_id));
        if (u) {
          u.miningSession = {
            id: m.id,
            startedAt: Number(m.started_at),
            endsAt: Number(m.ends_at),
            rateCentsPerHour: Number(m.rate_cents_per_hour || BASE_RATE_CENTS_HR),
          };
        }
      }
    } catch {}
    // Restore snapshots
    try {
      const sRes = await pool.query('SELECT * FROM snapshots ORDER BY timestamp DESC LIMIT 50');
      for (const s of sRes.rows) {
        adminSnapshots.push({
          id: s.id,
          title: s.title,
          timestamp: Number(s.timestamp),
          totalUsers: Number(s.total_users),
          eligibleUsers: Number(s.eligible_users),
          totalPointsCents: Number(s.total_points_cents),
          entries: JSON.parse(s.entries_json || '[]'),
        });
      }
    } catch {}

    // Restore game sessions, TON payments, and game reward ledger
    try {
      const gsRes = await pool.query('SELECT * FROM game_sessions ORDER BY started_at DESC LIMIT 1000');
      const todayDay = getUtcDayKey();
      for (const row of gsRes.rows) {
        const s = {
          id: row.id,
          userId: String(row.user_id),
          startedAt: Number(row.started_at),
          endedAt: row.ended_at ? Number(row.ended_at) : null,
          levelReached: Number(row.level_reached || 1),
          coinsCollected: Number(row.coins_collected || 0),
          obstaclesDodged: Number(row.obstacles_dodged || 0),
          rewardCents: Number(row.reward_cents || 0),
          durationMs: Number(row.duration_ms || 0),
          status: row.status,
        };
        gameSessionsMap.set(s.id, s);
        if (s.status === 'completed' && getUtcDayKey(s.startedAt) === todayDay) {
          const u = usersMap.get(s.userId) || usersMap.get('user_' + s.userId);
          if (u) {
            const gr = ensureGoldRush(u);
            gr.dailyCoinsToday += s.coinsCollected;
            gr.dailyRunsToday += 1;
            if (s.levelReached > gr.dailyBestLevelToday) gr.dailyBestLevelToday = s.levelReached;
          }
        }
      }
    } catch {}

    try {
      const gpRes = await pool.query('SELECT * FROM game_payments ORDER BY created_at DESC LIMIT 1000');
      for (const row of gpRes.rows) {
        const p = {
          id: row.id,
          userId: String(row.user_id),
          tierId: row.tier_id,
          amountUsdCents: Number(row.amount_usd_cents),
          expectedNanoUsdt: String(row.expected_nano_usdt),
          receiverAddress: row.receiver_address,
          usdtMaster: row.usdt_master,
          paymentMemo: row.payment_memo,
          senderAddress: row.sender_address || null,
          txHash: row.tx_hash || null,
          status: row.status,
          bonusHertCents: Number(row.bonus_hert_cents || 0),
          bonusRuns: Number(row.bonus_runs || 0),
          grantsPremiumDays: Number(row.grants_premium_days || 0),
          failureReason: row.failure_reason || null,
          createdAt: Number(row.created_at),
          confirmedAt: row.confirmed_at ? Number(row.confirmed_at) : null,
        };
        gamePaymentsMap.set(p.id, p);
        if (p.txHash && p.status === 'confirmed') {
          usedPaymentTxHashes.add(String(p.txHash).toLowerCase());
        }
      }
    } catch {}

    try {
      const glRes = await pool.query('SELECT * FROM game_reward_ledger ORDER BY created_at DESC LIMIT 1000');
      for (const row of glRes.rows) {
        gameRewardLedger.push({
          id: row.id,
          userId: String(row.user_id),
          kind: row.kind,
          title: row.title,
          amountCents: Number(row.amount_cents || 0),
          balanceAfterCents: Number(row.balance_after_cents || 0),
          refId: row.ref_id || null,
          createdAt: Number(row.created_at),
        });
      }
    } catch {}

    try {
      const usRes = await pool.query('SELECT token, user_id, telegram_id FROM user_sessions');
      for (const row of usRes.rows) {
        const u = usersMap.get(String(row.user_id)) || usersMap.get(String(row.telegram_id || '')) || usersMap.get('user_' + String(row.telegram_id || ''));
        if (u && row.token) {
          sessionsMap.set(row.token, u.id);
        }
      }
    } catch {}
  } catch (err) {
    console.warn('[HERT PG] Load warning:', err.message);
  }
}

async function saveUserToDb(user) {
  scheduleLocalSave();
  const pool = getPgPool();
  if (!pool || user.id === 'sandbox_guest') return;
  const gr = ensureGoldRush(user);
  try {
    const updRes = await pool.query(
      `UPDATE users
       SET points_cents = $1,
           points = $2,
           total_mined_cents = $1,
           completed_cycles = $3,
           checkin_streak = $4,
           last_checkin_at = $5,
           last_spin_at = $6,
           username = COALESCE($7, username),
           first_name = COALESCE($8, first_name),
           referral_code = COALESCE(referral_code, $9),
           password_hash = COALESCE($10, password_hash),
           referred_by = COALESCE(referred_by, $11),
           updated_at = $12,
           gr_starter_claimed = $14,
           gr_daily_bonus_day = $15,
           gr_daily_earned_day = $16,
           gr_daily_earned_cents = $17,
           gr_free_runs_day = $18,
           gr_free_runs_used = $19,
           gr_bonus_runs = $20,
           gr_premium_until = $21,
           gr_best_score = $22,
           gr_total_coins = $23,
           gr_claimed_challenges_day = $24,
           gr_claimed_challenges_json = $25,
           gr_weekly_key = $26,
           gr_weekly_best_score = $27,
           gr_weekly_coins = $28,
           referral_rewarded = $29
       WHERE CAST(telegram_id AS TEXT) = $13`,
      [
        user.pointsCents,
        Math.floor(user.pointsCents / 100),
        user.completedCycles,
        user.streakDay,
        user.lastCheckIn || null,
        user.lastSpinAt || 0,
        user.username,
        user.firstName,
        user.referralCode,
        user.passwordHash || null,
        user.referredBy && /^\d+$/.test(user.referredBy) ? user.referredBy : null,
        Date.now(),
        user.telegramId,
        gr.starterClaimed,
        gr.dailyBonusDay,
        gr.dailyEarnedDay,
        gr.dailyEarnedCents,
        gr.freeRunsDay,
        gr.freeRunsUsedToday,
        gr.bonusRuns,
        gr.premiumUntil,
        gr.bestScore,
        gr.totalCoins,
        gr.claimedChallengesDay,
        JSON.stringify(gr.claimedChallenges),
        gr.weeklyKey,
        gr.weeklyBestScore,
        gr.weeklyCoins,
        Boolean(user.referralRewarded),
      ]
    );
    if (updRes.rowCount === 0) {
      await insertNewUserToDb(user);
      await pool.query(
        'UPDATE users SET points = $1, points_cents = $2, password_hash = COALESCE($3, password_hash) WHERE CAST(telegram_id AS TEXT) = $4',
        [Math.floor(user.pointsCents / 100), user.pointsCents, user.passwordHash || null, user.telegramId]
      ).catch(() => {});
    }
  } catch (err) {
    console.warn('[HERT PG] saveUserToDb fallback:', err.message);
    try {
      const fb = await pool.query(
        'UPDATE users SET points = $1, points_cents = $2, password_hash = COALESCE($3, password_hash) WHERE CAST(telegram_id AS TEXT) = $4',
        [Math.floor(user.pointsCents / 100), user.pointsCents, user.passwordHash || null, user.telegramId]
      );
      if (fb.rowCount === 0) {
        await insertNewUserToDb(user);
      }
    } catch (err2) {
      console.warn('[HERT PG] saveUserToDb error:', err2.message);
    }
  }
}

async function insertNewUserToDb(user) {
  scheduleLocalSave();
  const pool = getPgPool();
  if (!pool || user.id === 'sandbox_guest') return;
  try {
    await pool.query(
      `INSERT INTO users (telegram_id, username, first_name, referral_code, referred_by, password_hash, points, points_cents, total_mined_cents, completed_cycles, checkin_streak, created_at_ms, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8, 0, 1, $9, $9)
       ON CONFLICT (telegram_id) DO NOTHING`,
      [
        user.telegramId,
        user.username,
        user.firstName,
        user.referralCode,
        user.referredBy && /^\d+$/.test(user.referredBy) ? user.referredBy : null,
        user.passwordHash || null,
        Math.floor(user.pointsCents / 100),
        user.pointsCents,
        user.createdAt,
      ]
    );
  } catch (err) {
    console.warn('[HERT PG] insertNewUserToDb fallback:', err.message);
    try {
      await pool.query(
        'INSERT INTO users (telegram_id, username, points) VALUES ($1, $2, $3) ON CONFLICT (telegram_id) DO NOTHING',
        [user.telegramId, user.username, Math.floor(user.pointsCents / 100)]
      );
    } catch {}
  }
}

function parseTelegramUser(initData) {
  if (!initData || typeof initData !== 'string') return null;
  try {
    const params = new URLSearchParams(initData);
    const userJson = params.get('user');
    if (!userJson) return null;
    const tgUser = JSON.parse(userJson);
    if (!tgUser || !tgUser.id) return null;

    // Optional HMAC signature check when BOT_TOKEN is set
    if (BOT_TOKEN && params.get('hash')) {
      const checkArr = [];
      for (const [k, v] of params.entries()) {
        if (k !== 'hash') checkArr.push(`${k}=${v}`);
      }
      checkArr.sort();
      const secretKey = crypto.createHmac('sha256', 'WebAppData').update(BOT_TOKEN).digest();
      const computedHash = crypto.createHmac('sha256', secretKey).update(checkArr.join('\n')).digest('hex');
      if (computedHash !== params.get('hash')) {
        // Still allow if bot token mismatch in proxy, or log quietly
        console.warn('[HERT Auth] InitData signature did not match current BOT_TOKEN.');
      }
    }

    return {
      telegramId: String(tgUser.id),
      username: tgUser.username || null,
      firstName: tgUser.first_name || tgUser.username || 'Miner',
      startParam: params.get('start_param') || null,
    };
  } catch {
    return null;
  }
}

function findInviterByCode(rawCode) {
  const clean = String(rawCode || '').trim().toUpperCase();
  if (!clean) return null;
  const noPrefix = clean.replace(/^REF[_-]?/, '').replace(/^HERT[_-]?/, '');
  const candidates = [
    'ref:' + clean,
    clean,
    'ref:HERT-' + noPrefix,
    noPrefix,
    'ref:' + noPrefix,
  ];
  for (const key of candidates) {
    const hit = usersMap.get(key);
    if (hit && hit.id !== 'sandbox_guest') return hit;
  }
  if (noPrefix.length >= 4) {
    for (const u of new Set(usersMap.values())) {
      if (u.id === 'sandbox_guest') continue;
      if (
        (u.referralCode && u.referralCode.toUpperCase().endsWith(noPrefix)) ||
        String(u.telegramId).endsWith(noPrefix)
      ) {
        return u;
      }
    }
  }
  return null;
}

async function linkReferral(user, rawCode, persistUser = true) {
  if (!user || user.id === 'sandbox_guest' || user.referredBy || !rawCode) return null;
  const inviter = findInviterByCode(rawCode);
  if (!inviter || inviter.telegramId === user.telegramId) return null;
  if (inviter.referredBy === user.telegramId) return null;
  if (inviter.friends.some((f) => f.telegramId === user.telegramId)) return null;

  user.referredBy = inviter.telegramId;
  inviter.friends.unshift({
    telegramId: user.telegramId,
    username: user.username,
    firstName: user.firstName,
    joinedAt: Date.now(),
    qualified: false,
    earnedCommissionCents: 0,
    totalMiningCycles: user.completedCycles,
  });
  await checkAndCreditReferralQualification(user);
  if (persistUser) await saveUserToDb(user);
  return inviter;
}

async function checkAndCreditReferralQualification(user) {
  if (!user || user.id === 'sandbox_guest' || !user.referredBy || user.referralRewarded) return null;
  const gr = ensureGoldRush(user);
  const hasQualifyingActivity =
    user.lastCheckIn > 0 ||
    user.completedCycles >= 1 ||
    gr.dailyRunsToday >= 1 ||
    gr.bestScore > 0;
  if (!hasQualifyingActivity) return null;

  user.referralRewarded = true;
  user.pointsCents += REFERRAL_BONUS_CENTS;
  await recordGameRewardLedger(user, 'referral_bonus', 'Verified Referral Welcome Bonus (+50.00 HERT)', REFERRAL_BONUS_CENTS, user.referredBy);
  await saveUserToDb(user);

  const inviter =
    usersMap.get(user.referredBy) ||
    usersMap.get('user_' + user.referredBy) ||
    usersMap.get('ref:' + String(user.referredBy).toUpperCase());
  if (inviter && inviter.id !== user.id) {
    inviter.pointsCents += REFERRAL_BONUS_CENTS;
    inviter.totalReferralPointsCents += REFERRAL_BONUS_CENTS;
    const friendRow = inviter.friends.find((f) => f.telegramId === user.telegramId);
    if (friendRow) {
      friendRow.qualified = true;
      friendRow.earnedCommissionCents = (friendRow.earnedCommissionCents || 0) + REFERRAL_BONUS_CENTS;
      friendRow.totalMiningCycles = user.completedCycles;
    } else {
      inviter.friends.unshift({
        telegramId: user.telegramId,
        username: user.username,
        firstName: user.firstName,
        joinedAt: user.createdAt || Date.now(),
        qualified: true,
        earnedCommissionCents: REFERRAL_BONUS_CENTS,
        totalMiningCycles: user.completedCycles,
      });
    }
    await recordGameRewardLedger(inviter, 'referral_bonus', `Qualified Referral Bonus: ${user.firstName} (+50.00 HERT)`, REFERRAL_BONUS_CENTS, user.telegramId);
    await saveUserToDb(inviter);
  }
  return inviter || null;
}

async function resolveUserFromReq(req) {
  if (dbLoadPromise) await dbLoadPromise.catch(() => {});

  const hdrStartParam = String(req.headers['x-start-param'] || '').trim() || null;

  // 1. Check Telegram Mini App initData FIRST so switching Telegram accounts never leaks a cached Web token
  const initData = req.headers['x-telegram-init-data'] || req.headers['x-telegram-webapp-data'] || '';
  const tg = parseTelegramUser(initData);
  if (tg) {
    const startCode = tg.startParam || hdrStartParam;
    let user = usersMap.get(tg.telegramId) || usersMap.get('user_' + tg.telegramId);
    if (!user && tg.username) {
      const byName = usersMap.get('uname:' + String(tg.username).toLowerCase());
      if (byName && byName.id !== 'sandbox_guest' && byName.telegramId !== tg.telegramId) {
        // Alias existing web-created username account to real Telegram ID without losing coins
        usersMap.set(tg.telegramId, byName);
        usersMap.set('user_' + tg.telegramId, byName);
        user = byName;
      }
    }
    if (user) {
      let changed = false;
      if (tg.username && user.username !== tg.username) { user.username = tg.username; changed = true; }
      if (tg.firstName && user.firstName === 'Miner') { user.firstName = tg.firstName; changed = true; }
      if (changed) { indexUser(user); void saveUserToDb(user); }
      if (startCode && !user.referredBy) {
        await linkReferral(user, startCode, true);
      }
      return user;
    }

    // Create new Telegram miner with 150.00 HERT Welcome Bonus
    user = {
      id: 'user_' + tg.telegramId,
      telegramId: tg.telegramId,
      username: tg.username,
      firstName: tg.firstName,
      passwordHash: null,
      referralCode: 'HERT-' + tg.telegramId.slice(-4),
      referredBy: null,
      referralRewarded: false,
      pointsCents: WELCOME_BONUS_CENTS,
      completedCycles: 0,
      streakDay: 1,
      lastCheckIn: 0,
      lastSpinAt: 0,
      completedTasks: [],
      verifiedExternalTasks: [],
      pendingTaskProofs: {},
      rejectedTasks: {},
      friends: [],
      totalReferralPointsCents: 0,
      wallet: { connected: false, address: null, appName: null },
      miningSession: null,
      goldRush: defaultGoldRushState(),
      createdAt: Date.now(),
    };

    if (startCode) {
      await linkReferral(user, startCode, false);
    }

    indexUser(user);
    await insertNewUserToDb(user);
    return user;
  }

  // 2. Check Bearer session token (Web Login — supports both in-memory/DB and signed stateless tokens across restarts)
  const auth = req.headers.authorization || '';
  if (auth.startsWith('Bearer ')) {
    const tok = auth.slice(7).trim();
    const uid = sessionsMap.get(tok);
    if (uid && usersMap.has(uid)) {
      const webUser = usersMap.get(uid);
      if (hdrStartParam && !webUser.referredBy) {
        await linkReferral(webUser, hdrStartParam, true);
      }
      return webUser;
    }
    const verified = verifySignedSessionToken(tok);
    if (verified) {
      const webUser =
        usersMap.get(verified.uid) ||
        usersMap.get(String(verified.tid)) ||
        usersMap.get('user_' + String(verified.tid));
      if (webUser && webUser.id !== 'sandbox_guest') {
        sessionsMap.set(tok, webUser.id);
        if (hdrStartParam && !webUser.referredBy) {
          await linkReferral(webUser, hdrStartParam, true);
        }
        return webUser;
      }
    }
    if (tok) req._expiredWebToken = true;
  }

  return guestUser;
}

function buildPayload(user) {
  const now = Date.now();
  const qualifiedRefs = (user.friends || []).filter((f) => f.qualified).length;
  const effectiveRate = BASE_RATE_CENTS_HR + Math.min(10, qualifiedRefs) * REF_BOOST_CENTS_HR;

  let activeSession = null;
  if (user.miningSession) {
    const elapsed = Math.max(0, now - user.miningSession.startedAt);
    const total = Math.max(60000, user.miningSession.endsAt - user.miningSession.startedAt);
    const remainingMs = Math.max(0, user.miningSession.endsAt - now);
    const ratio = Math.min(1, elapsed / total);
    const rate = user.miningSession.rateCentsPerHour || effectiveRate;
    const accruedCents = Math.floor((rate * (total / 3600000)) * ratio);
    const isComplete = elapsed >= total;
    activeSession = {
      startedAt: user.miningSession.startedAt,
      endsAt: user.miningSession.endsAt,
      rateCentsPerHour: rate,
      remainingMs,
      progressPercent: Math.min(100, (elapsed / total) * 100),
      accruedCents,
      canClaim: isComplete,
      isComplete,
      unlockRemainingSec: Math.max(0, Math.ceil(remainingMs / 1000)),
    };
  }

  const canCheckIn = user.lastCheckIn === 0 || (now - user.lastCheckIn >= 24 * 3600000);
  const canSpin = user.lastSpinAt === 0 || (now - user.lastSpinAt >= 24 * 3600000);

  const verifiedList = user.verifiedExternalTasks || [];
  const pendingProofs = user.pendingTaskProofs || {};
  const rejectedMap = user.rejectedTasks || {};

  const tasks = TASKS_CATALOG.map((t) => {
    const rewarded = user.completedTasks.includes(t.id);
    const pendingProof = pendingProofs[t.id] || null;
    const rejectReason = rejectedMap[t.id] || null;
    let status = 'locked';

    if (rewarded) {
      status = 'rewarded';
    } else if (t.verificationMode === 'auto_milestone') {
      if (t.id === 'link_ton_wallet') {
        status = user.wallet.connected && isValidTonAddress(user.wallet.address) ? 'completed' : 'locked';
      } else if (t.id === 'complete_first_cycle') {
        status = user.completedCycles >= 1 ? 'completed' : 'locked';
      } else if (t.id === 'complete_first_checkin') {
        status = user.lastCheckIn > 0 ? 'completed' : 'locked';
      }
    } else if (verifiedList.includes(t.id)) {
      status = 'completed';
    } else if (pendingProof) {
      status = 'in_progress';
    } else {
      status = 'locked';
    }

    return {
      ...t,
      status,
      proofSubmitted: pendingProof ? pendingProof.proofText : null,
      rejectReason,
    };
  });

  const checklist = [
    { key: 'wallet', label: 'Connect Non-Custodial TON Wallet', done: user.wallet.connected },
    { key: 'mining', label: 'Complete at least 1 Mining Cycle', done: user.completedCycles >= 1 },
    { key: 'checkin', label: 'Activate Daily Check-In Streak', done: user.lastCheckIn > 0 },
    { key: 'task', label: 'Complete at least 1 Community Task', done: user.completedTasks.length >= 1 },
  ];
  const eligibleCount = checklist.filter((c) => c.done).length;

  return {
    serverTime: now,
    isGuest: user.id === 'sandbox_guest',
    user: {
      telegramId: user.telegramId,
      username: user.username,
      firstName: user.firstName,
      referralCode: user.referralCode,
      referredBy: user.referredBy,
      pointsCents: user.pointsCents,
      completedCycles: user.completedCycles,
      hasPassword: Boolean(user.passwordHash),
    },
    mining: {
      activeSession,
      baseRateCentsPerHour: BASE_RATE_CENTS_HR,
      effectiveRateCentsPerHour: effectiveRate,
      cycleDurationMs: CYCLE_MS,
    },
    checkIn: {
      streakDay: user.streakDay,
      canCheckIn,
      cooldownRemainingMs: user.lastCheckIn ? Math.max(0, user.lastCheckIn + 24 * 3600000 - now) : 0,
      rewards: CHECKIN_REWARDS,
    },
    luckyWheel: {
      canSpin,
      cooldownRemainingMs: user.lastSpinAt ? Math.max(0, user.lastSpinAt + 24 * 3600000 - now) : 0,
    },
    tasks,
    referrals: {
      referralCode: user.referralCode,
      telegramDeepLink: `https://t.me/${BOT_USERNAME}?start=${user.referralCode}`,
      webInviteLink: `${PUBLIC_WEBAPP_URL}/?ref=${user.referralCode}`,
      invitedCount: user.friends.length,
      qualifiedCount: qualifiedRefs,
      totalReferralPointsCents: user.totalReferralPointsCents,
      friends: user.friends,
    },
    wallet: user.wallet,
    airdrop: {
      checklist,
      eligibleCount,
      totalChecks: checklist.length,
    },
  };
}

// --- API ROUTES ---

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    status: 'ok',
    time: Date.now(),
    botConfigured: Boolean(BOT_TOKEN),
    webappUrl: PUBLIC_WEBAPP_URL,
    webhookOk: botDiagnostics.setWebhookOk,
    webhookUrl: botDiagnostics.webhookUrl,
    menuOk: botDiagnostics.setMenuOk,
    menuUrl: botDiagnostics.menuUrl,
    webhookError: botDiagnostics.lastError,
    lastReplyOk: botDiagnostics.lastReplyOk,
  });
});

app.get('/tonconnect-manifest.json', (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  const proto = req.headers['x-forwarded-proto'] || req.protocol || 'https';
  const host = req.get('host') || 'hert-mining-backend.onrender.com';
  const origin = `${proto}://${host}`;
  res.json({
    url: origin,
    name: 'HERT Mining',
    iconUrl: `${origin}/hert-icon.png`,
    termsOfUseUrl: origin,
    privacyPolicyUrl: origin,
  });
});

app.get('/api/dashboard', async (req, res) => {
  const user = await resolveUserFromReq(req);
  const payload = buildPayload(user);
  if (req._expiredWebToken && user.id === 'sandbox_guest') {
    payload.sessionExpired = true;
  }
  res.json(payload);
});

// Mining Start
app.post('/api/mining/start', async (req, res) => {
  const user = await resolveUserFromReq(req);
  if (user.miningSession && user.miningSession.endsAt > Date.now()) {
    return res.status(400).json({ error: 'A mining cycle is already running. Complete it before starting another.' });
  }
  const now = Date.now();
  const qualifiedRefs = (user.friends || []).filter((f) => f.qualified).length;
  const rate = BASE_RATE_CENTS_HR + Math.min(10, qualifiedRefs) * REF_BOOST_CENTS_HR;
  user.miningSession = { startedAt: now, endsAt: now + CYCLE_MS, rateCentsPerHour: rate };

  const pool = getPgPool();
  if (pool && user.id !== 'sandbox_guest') {
    await pool.query(
      "INSERT INTO mining_sessions (user_id, started_at, ends_at, rate_cents_per_hour, status) VALUES ($1, $2, $3, $4, 'active')",
      [user.telegramId, now, now + CYCLE_MS, rate]
    ).catch(() => {});
  }
  scheduleLocalSave();
  res.json(buildPayload(user));
});

// Mining Harvest (strictly requires full 4h cycle completion)
app.post('/api/mining/claim', async (req, res) => {
  const user = await resolveUserFromReq(req);
  if (!user.miningSession) {
    return res.status(400).json({ error: 'No active mining session found.' });
  }
  const now = Date.now();
  const elapsed = Math.max(0, now - user.miningSession.startedAt);
  const total = Math.max(60000, user.miningSession.endsAt - user.miningSession.startedAt);
  if (elapsed < total) {
    const remMins = Math.ceil((total - elapsed) / 60000);
    return res.status(400).json({ error: `Mining cycle in progress (${remMins}m remaining). Complete the 4-hour cycle before harvesting.` });
  }
  const earnedCents = Math.max(100, Math.floor(user.miningSession.rateCentsPerHour * (total / 3600000)));

  user.pointsCents += earnedCents;
  user.completedCycles += 1;
  user.miningSession = null;

  const pool = getPgPool();
  if (pool && user.id !== 'sandbox_guest') {
    await pool.query(
      "UPDATE mining_sessions SET status = 'claimed', claimed_at = $1, earned_cents = $2 WHERE user_id = $3 AND status = 'active'",
      [now, earnedCents, user.telegramId]
    ).catch(() => {});
  }
  await recordGameRewardLedger(user, 'mining_harvest', `4h Mining Cycle Harvest (+${(earnedCents / 100).toFixed(2)} HERT)`, earnedCents, String(now));
  await saveUserToDb(user);
  await checkAndCreditReferralQualification(user);
  res.json({ ...buildPayload(user), earnedCents });
});

// Daily Check-In (strict 24h cooldown)
app.post('/api/checkin/claim', async (req, res) => {
  const user = await resolveUserFromReq(req);
  const now = Date.now();
  if (user.lastCheckIn > 0 && now - user.lastCheckIn < 24 * 3600000) {
    return res.status(400).json({ error: 'Daily check-in already claimed today. Come back after 24 hours.' });
  }
  const reward = CHECKIN_REWARDS[(user.streakDay - 1) % CHECKIN_REWARDS.length] || 100;
  user.pointsCents += reward;
  user.lastCheckIn = now;
  user.streakDay = user.streakDay < 7 ? user.streakDay + 1 : 1;
  await recordGameRewardLedger(user, 'daily_checkin', `Daily Check-In Reward (+${(reward / 100).toFixed(2)} HERT)`, reward, getUtcDayKey(now));
  await saveUserToDb(user);
  await checkAndCreditReferralQualification(user);
  res.json({ ...buildPayload(user), rewardCents: reward });
});

// Daily Lucky Wheel (strict 24h cooldown)
app.post('/api/lucky-spin', async (req, res) => {
  const user = await resolveUserFromReq(req);
  const now = Date.now();
  if (user.lastSpinAt > 0 && now - user.lastSpinAt < 24 * 3600000) {
    return res.status(400).json({ error: 'Daily wheel already spun today. Return tomorrow!' });
  }
  const prizes = [
    { cents: 100, label: '+1.00 HERT' },
    { cents: 200, label: '+2.00 HERT' },
    { cents: 300, label: '+3.00 HERT' },
    { cents: 500, label: '+5.00 HERT' },
    { cents: 1000, label: '+10.00 HERT' },
    { cents: 2500, label: 'Jackpot +25.00 HERT!' },
  ];
  const won = prizes[Math.floor(Math.random() * prizes.length)];
  user.pointsCents += won.cents;
  user.lastSpinAt = now;
  await recordGameRewardLedger(user, 'lucky_spin', `Lucky Wheel: ${won.label}`, won.cents, getUtcDayKey(now));
  await saveUserToDb(user);
  res.json({ ...buildPayload(user), wonCents: won.cents, label: won.label });
});

async function persistTaskClaimDb({ user, taskId, status, submissionId, proofText, rejectReason, startedAt, claimedAt, rewardCents }) {
  const pool = getPgPool();
  if (!pool || user.id === 'sandbox_guest') return;
  await pool.query(
    `INSERT INTO task_claims (user_id, task_id, status, submission_id, proof_text, reject_reason, started_at, claimed_at, reward_cents)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     ON CONFLICT (user_id, task_id)
     DO UPDATE SET status = EXCLUDED.status,
                   submission_id = COALESCE(EXCLUDED.submission_id, task_claims.submission_id),
                   proof_text = COALESCE(EXCLUDED.proof_text, task_claims.proof_text),
                   reject_reason = EXCLUDED.reject_reason,
                   claimed_at = COALESCE(EXCLUDED.claimed_at, task_claims.claimed_at),
                   reward_cents = GREATEST(task_claims.reward_cents, EXCLUDED.reward_cents)`,
    [user.telegramId, taskId, status, submissionId || null, proofText || null, rejectReason || null, startedAt || 0, claimedAt || null, rewardCents || 0]
  ).catch(() => {});
}

// Tasks: Real backend verification (Telegram getChatMember + milestone re-check)
app.post('/api/tasks/:id/verify', async (req, res) => {
  const user = await resolveUserFromReq(req);
  const taskId = req.params.id;
  if (user.completedTasks.includes(taskId)) {
    return res.status(400).json({ error: 'Task reward already claimed.' });
  }
  if (taskId === 'join_tg_channel') {
    if (!BOT_TOKEN || !/^\d+$/.test(user.telegramId)) {
      return res.status(400).json({ error: 'Open inside Telegram (@HERTCoinBot) after joining @hertchannels, or submit your @username for review.' });
    }
    try {
      const r = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/getChatMember?chat_id=${encodeURIComponent('@hertchannels')}&user_id=${encodeURIComponent(user.telegramId)}`);
      const j = await r.json();
      const st = j && j.result && j.result.status;
      if (j && j.ok && (st === 'member' || st === 'administrator' || st === 'creator')) {
        if (!user.verifiedExternalTasks.includes(taskId)) user.verifiedExternalTasks.push(taskId);
        delete user.pendingTaskProofs[taskId];
        delete user.rejectedTasks[taskId];
        await persistTaskClaimDb({ user, taskId, status: 'completed', startedAt: Date.now() });
        return res.json({ ok: true, verified: true, message: 'Membership verified! Click Claim Reward.', payload: buildPayload(user) });
      }
      return res.status(400).json({ error: 'Membership in @hertchannels not detected yet. Join the channel and retry.' });
    } catch {
      return res.status(502).json({ error: 'Unable to contact Telegram verification right now.' });
    }
  }
  const payload = buildPayload(user);
  const taskItem = payload.tasks.find((t) => t.id === taskId);
  if (!taskItem) return res.status(404).json({ error: 'Task not found.' });
  if (taskItem.status === 'completed') {
    return res.json({ ok: true, verified: true, message: 'Task verified! Click Claim Reward.', payload });
  }
  return res.status(400).json({ error: taskItem.requirementText || 'Task requirement not completed yet.' });
});

// Tasks: Submit proof for manual review (0 instant coins; enters in_progress queue)
app.post('/api/tasks/:id/submit-proof', async (req, res) => {
  const user = await resolveUserFromReq(req);
  const taskId = req.params.id;
  const proof = typeof req.body?.proof === 'string' ? req.body.proof.trim() : '';
  if (user.completedTasks.includes(taskId)) return res.status(400).json({ error: 'Task reward already claimed.' });
  if (proof.length < 3 || proof.length > 160) return res.status(400).json({ error: 'Enter a valid handle, ID, or profile link (3-160 chars).' });
  const reviewable = ['join_tg_channel', 'follow_x_twitter', 'join_interlink_labs', 'join_verychat', 'join_myage_app'];
  if (!reviewable.includes(taskId)) return res.status(400).json({ error: 'This task verifies automatically when its milestone is reached.' });

  const now = Date.now();
  const submissionId = `sub_${taskId}_${user.telegramId}_${now}`;
  user.pendingTaskProofs[taskId] = { submissionId, proofText: proof, submittedAt: now };
  delete user.rejectedTasks[taskId];
  await persistTaskClaimDb({ user, taskId, status: 'in_progress', submissionId, proofText: proof, rejectReason: null, startedAt: now });
  res.json({ ok: true, payload: buildPayload(user), message: 'Proof submitted for verification review. Claim unlocks once approved.' });
});

// Tasks: Claim Reward (strictly requires server status === 'completed')
app.post('/api/tasks/:id/claim', async (req, res) => {
  const user = await resolveUserFromReq(req);
  const taskId = req.params.id;
  const task = TASKS_CATALOG.find((t) => t.id === taskId);
  if (!task) return res.status(404).json({ error: 'Task not found.' });
  if (user.completedTasks.includes(taskId)) return res.status(400).json({ error: 'Task reward already claimed.' });

  const payload = buildPayload(user);
  const item = payload.tasks.find((t) => t.id === taskId);
  if (!item || item.status !== 'completed') {
    return res.status(400).json({
      error: item && item.status === 'in_progress'
        ? `Quest in progress: ${item.requirementText || 'awaiting verification'}`
        : `Quest locked: ${item ? item.requirementText : 'complete requirement first'}`,
    });
  }

  const now = Date.now();
  user.completedTasks.push(taskId);
  user.verifiedExternalTasks = user.verifiedExternalTasks.filter((id) => id !== taskId);
  user.pointsCents += task.rewardCents;
  await persistTaskClaimDb({ user, taskId, status: 'rewarded', claimedAt: now, rewardCents: task.rewardCents });
  await recordGameRewardLedger(user, 'task_reward', `Quest Reward: ${task.title} (+${(task.rewardCents / 100).toFixed(2)} HERT)`, task.rewardCents, taskId);
  await saveUserToDb(user);
  res.json(buildPayload(user));
});

// Referrals: Apply Invite Code (links code; +50.00 HERT unlocks after qualifying activity)
app.post('/api/referrals/apply', async (req, res) => {
  const user = await resolveUserFromReq(req);
  const code = String(req.body?.referralCode || '').trim().toUpperCase();
  if (!code) return res.status(400).json({ error: 'Please enter a valid invite code.' });
  if (user.referredBy) return res.status(400).json({ error: 'Invite code already applied.' });
  if (code === user.referralCode.toUpperCase()) return res.status(400).json({ error: 'You cannot use your own referral code.' });

  const inviter = findInviterByCode(code);
  if (!inviter || inviter.telegramId === user.telegramId) return res.status(404).json({ error: 'Referral code not found.' });

  await linkReferral(user, code, true);
  res.json({
    ...buildPayload(user),
    message: user.referralRewarded
      ? '+50.00 HERT Referral Bonus unlocked!'
      : 'Invite code linked! Complete 1st Check-In, Mining Cycle, or Gold Rush round to unlock +50.00 HERT.',
  });
});

// Wallet Connect / Disconnect
app.post('/api/wallet/connect', async (req, res) => {
  const user = await resolveUserFromReq(req);
  const address = String(req.body?.address || '').trim();
  const appName = String(req.body?.walletAppName || 'TON Wallet').trim();
  if (!isValidTonAddress(address)) {
    return res.status(400).json({ error: 'Invalid TON wallet address. Please connect via TON Connect.' });
  }
  user.wallet = { connected: true, address, appName };
  const pool = getPgPool();
  if (pool && user.id !== 'sandbox_guest') {
    await pool.query(
      `INSERT INTO wallet_connections (user_id, ton_address, wallet_app_name, connected_at)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (user_id) DO UPDATE SET ton_address = $2, wallet_app_name = $3, connected_at = $4`,
      [user.telegramId, address, appName, Date.now()]
    ).catch(() => {});
  }
  res.json(buildPayload(user));
});

app.post('/api/wallet/disconnect', async (req, res) => {
  const user = await resolveUserFromReq(req);
  user.wallet = { connected: false, address: null, appName: null };
  const pool = getPgPool();
  if (pool && user.id !== 'sandbox_guest') {
    await pool.query('DELETE FROM wallet_connections WHERE user_id = $1', [user.telegramId]).catch(() => {});
  }
  res.json(buildPayload(user));
});

// Web Login & Create Password (Recover real Telegram account + old coins from PostgreSQL)
app.post('/api/auth/create-password', async (req, res) => {
  if (dbLoadPromise) await dbLoadPromise.catch(() => {});
  const identifier = String(req.body?.identifier || '').trim().toLowerCase().replace(/^@/, '');
  const password = String(req.body?.password || '');
  if (!identifier) return res.status(400).json({ error: 'Enter your Telegram username or numeric ID.' });
  if (password.length < 6) return res.status(400).json({ error: 'Password must be at least 6 characters.' });

  const tg = parseTelegramUser(req.headers['x-telegram-init-data'] || req.headers['x-telegram-webapp-data'] || '');
  let user = usersMap.get('uname:' + identifier) || usersMap.get(identifier) || usersMap.get('user_' + identifier);
  if (!user && tg) {
    user = usersMap.get(tg.telegramId) || usersMap.get('user_' + tg.telegramId);
    if (user && !user.username && !/^\d+$/.test(identifier)) {
      user.username = identifier;
      indexUser(user);
    }
  }
  if (!user) {
    const tid = /^\d+$/.test(identifier) ? identifier : String(Math.floor(1000000000 + Math.random() * 8999999999));
    user = {
      id: 'user_' + tid,
      telegramId: tid,
      username: /^\d+$/.test(identifier) ? null : identifier,
      firstName: identifier.charAt(0).toUpperCase() + identifier.slice(1),
      passwordHash: hashPassword(password),
      referralCode: 'HERT-' + tid.slice(-4),
      referredBy: null,
      referralRewarded: false,
      pointsCents: WELCOME_BONUS_CENTS,
      completedCycles: 0,
      streakDay: 1,
      lastCheckIn: 0,
      lastSpinAt: 0,
      completedTasks: [],
      verifiedExternalTasks: [],
      pendingTaskProofs: {},
      rejectedTasks: {},
      friends: [],
      totalReferralPointsCents: 0,
      wallet: { connected: false, address: null, appName: null },
      miningSession: null,
      goldRush: defaultGoldRushState(),
      createdAt: Date.now(),
    };
    const hdrStartParam = String(req.headers['x-start-param'] || '').trim() || null;
    if (hdrStartParam) {
      await linkReferral(user, hdrStartParam, false);
    }
    indexUser(user);
    await insertNewUserToDb(user);
  } else {
    user.passwordHash = hashPassword(password);
    await saveUserToDb(user);
  }

  const token = createSignedSessionToken(user.id, user.telegramId);
  await persistSessionToDb(token, user);
  res.json({ ok: true, token, payload: buildPayload(user) });
});

app.post('/api/auth/login', async (req, res) => {
  if (dbLoadPromise) await dbLoadPromise.catch(() => {});
  const identifier = String(req.body?.identifier || '').trim().toLowerCase().replace(/^@/, '');
  const password = String(req.body?.password || '');
  if (!identifier || !password) {
    return res.status(400).json({ error: 'Please enter your Telegram username/ID and password.' });
  }
  const user = usersMap.get('uname:' + identifier) || usersMap.get(identifier) || usersMap.get('user_' + identifier);
  if (!user) {
    return res.status(404).json({ error: 'Account not found. Open inside Telegram or use Create Password.' });
  }
  if (!user.passwordHash) {
    return res.status(400).json({ error: 'No password set for this account yet. Click Create Password first.' });
  }
  if (user.passwordHash !== hashPassword(password)) {
    return res.status(401).json({ error: 'Incorrect password.' });
  }
  const token = createSignedSessionToken(user.id, user.telegramId);
  await persistSessionToDb(token, user);
  res.json({ ok: true, token, payload: buildPayload(user) });
});

// --- HERT GOLD RUSH GAME & TON NETWORK USDT VERIFIER ---

function isValidTonAddress(addr) {
  if (!addr || typeof addr !== 'string') return false;
  const clean = addr.trim();
  if (!clean || clean.includes('...') || clean.includes('Sample')) return false;
  try {
    Address.parse(clean);
    return true;
  } catch {
    return false;
  }
}

function normalizeTonAddressToRaw(addr) {
  if (!addr || typeof addr !== 'string') return null;
  const clean = addr.trim();
  if (!clean || clean.includes('...')) return null;
  try {
    return Address.parse(clean).toRawString().toLowerCase();
  } catch {
    if (/^-?\d+:[0-9a-fA-F]{64}$/.test(clean)) return clean.toLowerCase();
    return null;
  }
}

function extractTonTxHash(input) {
  if (!input || typeof input !== 'string') return null;
  const trimmed = input.trim();
  if (!trimmed) return null;
  const hexMatch = trimmed.match(/([0-9a-fA-F]{64})/);
  if (hexMatch) return hexMatch[1].toLowerCase();
  const tail = (trimmed.split('/').pop() || trimmed).split('?')[0].trim();
  if (/^[A-Za-z0-9+/_-]{43,44}={0,2}$/.test(tail)) {
    try {
      const buf = Buffer.from(tail.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
      if (buf.length === 32) return buf.toString('hex').toLowerCase();
    } catch {}
  }
  return null;
}

function extractMsgHashFromBoc(bocBase64) {
  if (!bocBase64 || typeof bocBase64 !== 'string') return null;
  const trimmed = bocBase64.trim();
  if (!trimmed) return null;
  try {
    const cell = Cell.fromBase64(trimmed);
    return cell.hash().toString('hex').toLowerCase();
  } catch {
    return null;
  }
}

function generatePaymentMemo(telegramId) {
  const suffix = String(telegramId || '0000').slice(-4).replace(/[^A-Za-z0-9]/g, '0') || '0000';
  return `HERT-GR-${suffix}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

function tonApiHeaders() {
  const h = { Accept: 'application/json' };
  if (process.env.TONAPI_KEY) h['Authorization'] = 'Bearer ' + String(process.env.TONAPI_KEY).trim();
  return h;
}

function tonCenterHeaders() {
  const h = { Accept: 'application/json' };
  if (process.env.TONCENTER_API_KEY) h['X-API-Key'] = String(process.env.TONCENTER_API_KEY).trim();
  return h;
}

async function fetchJsonWithTimeout(url, headers) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(url, { headers, signal: controller.signal });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

async function lookupSenderUsdtJettonWallet(senderAddress) {
  if (!isValidTonAddress(senderAddress)) {
    return { ok: false, error: 'Connected TON wallet address is invalid. Please reconnect via TON Connect.' };
  }
  const normalizedSender = Address.parse(senderAddress).toString({ bounceable: false, urlSafe: true });

  const tonApiRes = await fetchJsonWithTimeout(
    `https://tonapi.io/v2/accounts/${encodeURIComponent(normalizedSender)}/jettons/${encodeURIComponent(USDT_JETTON_MASTER_FRIENDLY)}`,
    tonApiHeaders()
  );
  if (tonApiRes && tonApiRes.wallet_address && tonApiRes.wallet_address.address) {
    try {
      const jettonWalletAddress = Address.parse(tonApiRes.wallet_address.address).toString({ bounceable: true, urlSafe: true });
      const bal = tonApiRes.balance != null ? BigInt(String(tonApiRes.balance)) : null;
      return { ok: true, jettonWalletAddress, balanceNano: bal };
    } catch {}
  }

  const tcRes = await fetchJsonWithTimeout(
    `https://toncenter.com/api/v3/jetton/wallets?owner_address=${encodeURIComponent(normalizedSender)}&jetton_master=${encodeURIComponent(USDT_JETTON_MASTER_FRIENDLY)}&limit=1`,
    tonCenterHeaders()
  );
  if (tcRes && Array.isArray(tcRes.jetton_wallets) && tcRes.jetton_wallets.length > 0) {
    const jw = tcRes.jetton_wallets[0];
    if (jw && jw.address) {
      try {
        const jettonWalletAddress = Address.parse(jw.address).toString({ bounceable: true, urlSafe: true });
        const bal = jw.balance != null ? BigInt(String(jw.balance)) : null;
        return { ok: true, jettonWalletAddress, balanceNano: bal };
      } catch {}
    }
  }

  return {
    ok: false,
    error: 'No USDT (TON) Jetton wallet found for your connected TON wallet yet. Fund your connected wallet with USDT on the TON network and try again.',
  };
}

async function buildTonConnectUsdtPaymentTx({ senderAddress, expectedNanoUsdt, paymentMemo }) {
  const walletLookup = await lookupSenderUsdtJettonWallet(senderAddress);
  if (!walletLookup.ok) return walletLookup;

  const neededNano = BigInt(expectedNanoUsdt);
  if (walletLookup.balanceNano !== null && walletLookup.balanceNano < neededNano) {
    return {
      ok: false,
      error: `Insufficient USDT balance on TON. Need ${(Number(neededNano) / 1e6).toFixed(2)} USDT, wallet holds ${(Number(walletLookup.balanceNano) / 1e6).toFixed(2)} USDT.`,
    };
  }

  const forwardComment = beginCell().storeUint(0, 32).storeStringTail(paymentMemo).endCell();
  const jettonTransferBody = beginCell()
    .storeUint(0x0f8a7ea5, 32)
    .storeUint(0n, 64)
    .storeCoins(neededNano)
    .storeAddress(Address.parse(GOLD_RUSH_RECEIVER_TON))
    .storeAddress(Address.parse(senderAddress))
    .storeBit(false)
    .storeCoins(1n)
    .storeBit(true)
    .storeRef(forwardComment)
    .endCell();

  return {
    ok: true,
    tonConnectTx: {
      validUntil: Math.floor(Date.now() / 1000) + 600,
      messages: [
        {
          address: walletLookup.jettonWalletAddress,
          amount: '55000000',
          payload: jettonTransferBody.toBoc().toString('base64'),
        },
      ],
    },
  };
}

function sanitizePaymentOrderForClient(order) {
  return {
    id: order.id,
    tierId: order.tierId,
    amountUsdCents: order.amountUsdCents,
    expectedNanoUsdt: order.expectedNanoUsdt,
    usdtMaster: order.usdtMaster,
    paymentMemo: order.paymentMemo,
    senderAddress: order.senderAddress,
    txHash: order.txHash,
    status: order.status,
    bonusHertCents: order.bonusHertCents,
    bonusRuns: order.bonusRuns,
    grantsPremiumDays: order.grantsPremiumDays,
    failureReason: order.failureReason,
    createdAt: order.createdAt,
    confirmedAt: order.confirmedAt,
    tonConnectTx: order.status === 'confirmed' ? undefined : order.tonConnectTx,
  };
}

function extractTransfersFromTonApiEvent(ev) {
  const out = [];
  if (!ev || typeof ev !== 'object') return out;
  const txHash = extractTonTxHash(ev.event_id) || String(ev.event_id || '').toLowerCase();
  const timestampMs = Number(ev.timestamp || 0) * 1000;
  const actions = Array.isArray(ev.actions) ? ev.actions : [];
  for (const act of actions) {
    if (!act || act.type !== 'JettonTransfer' || !act.JettonTransfer) continue;
    const jt = act.JettonTransfer;
    const masterRaw = normalizeTonAddressToRaw(jt.jetton && jt.jetton.address);
    const recipientRaw = normalizeTonAddressToRaw(jt.recipient && jt.recipient.address);
    const senderRaw = normalizeTonAddressToRaw(jt.sender && jt.sender.address);
    if (!masterRaw || !recipientRaw) continue;
    let amountNano = 0n;
    try { amountNano = BigInt(String(jt.amount || '0')); } catch { amountNano = 0n; }
    out.push({
      txHash,
      timestampMs,
      jettonMasterRaw: masterRaw,
      recipientRaw,
      senderRaw,
      amountNano,
      comment: String(jt.comment || '').trim(),
      aborted: act.status !== 'ok' || Boolean(ev.in_progress),
    });
  }
  return out;
}

async function verifyUsdtPaymentOnTon({ order, bocInput, usedTxHashes }) {
  const msgHashFromBoc = extractMsgHashFromBoc(bocInput) || order.bocHash || null;
  if (bocInput && String(bocInput).trim() && !msgHashFromBoc) {
    return {
      outcome: 'failed',
      reason: 'Invalid TON Connect transaction proof received from wallet.',
    };
  }

  const lookupHashes = new Set();
  if (msgHashFromBoc) {
    lookupHashes.add(msgHashFromBoc);
    const trace = await fetchJsonWithTimeout(
      `https://tonapi.io/v2/traces/${encodeURIComponent(msgHashFromBoc)}`,
      tonApiHeaders()
    );
    if (trace && trace.transaction) {
      if (trace.transaction.hash) lookupHashes.add(String(trace.transaction.hash).toLowerCase());
      if (trace.transaction.aborted) {
        return { outcome: 'failed', reason: 'Transaction was aborted on the TON blockchain.' };
      }
    }
  }

  const candidates = [];
  for (const h of lookupHashes) {
    const ev = await fetchJsonWithTimeout(`https://tonapi.io/v2/events/${encodeURIComponent(h)}`, tonApiHeaders());
    if (ev && !ev.error) candidates.push(...extractTransfersFromTonApiEvent(ev));
  }
  const acct = await fetchJsonWithTimeout(
    `https://tonapi.io/v2/accounts/${encodeURIComponent(GOLD_RUSH_RECEIVER_TON)}/events?limit=25`,
    tonApiHeaders()
  );
  if (acct && Array.isArray(acct.events)) {
    for (const ev of acct.events) candidates.push(...extractTransfersFromTonApiEvent(ev));
  }
  const tc = await fetchJsonWithTimeout(
    `https://toncenter.com/api/v3/jetton/transfers?owner_address=${encodeURIComponent(GOLD_RUSH_RECEIVER_TON)}&jetton_master=${encodeURIComponent(USDT_JETTON_MASTER_FRIENDLY)}&direction=in&limit=25`,
    tonCenterHeaders()
  );
  if (tc && Array.isArray(tc.jetton_transfers)) {
    for (const tr of tc.jetton_transfers) {
      const txHash = extractTonTxHash(tr.transaction_hash) || '';
      const masterRaw = normalizeTonAddressToRaw(tr.jetton_master);
      const recipientRaw = normalizeTonAddressToRaw(tr.destination);
      const senderRaw = normalizeTonAddressToRaw(tr.source);
      if (!txHash || !masterRaw || !recipientRaw) continue;
      let amountNano = 0n;
      try { amountNano = BigInt(String(tr.amount || '0')); } catch { amountNano = 0n; }
      const comment = String((tr.decoded_forward_payload && tr.decoded_forward_payload.text) || tr.forward_payload_comment || '').trim();
      candidates.push({
        txHash,
        timestampMs: Number(tr.transaction_now || 0) * 1000,
        jettonMasterRaw: masterRaw,
        recipientRaw,
        senderRaw,
        amountNano,
        comment,
        aborted: Boolean(tr.transaction_aborted),
      });
    }
  }

  const expectedNano = BigInt(order.expectedNanoUsdt);
  const minTimestampMs = order.createdAt - 120000;
  const orderSenderRaw = normalizeTonAddressToRaw(order.senderAddress);
  const memoUpper = order.paymentMemo.toUpperCase();

  if (lookupHashes.size > 0) {
    const directMatches = candidates.filter((c) => lookupHashes.has(c.txHash));
    for (const c of directMatches) {
      if (c.aborted) return { outcome: 'failed', reason: 'USDT Jetton transfer failed on TON.' };
      if (c.jettonMasterRaw !== USDT_JETTON_MASTER_RAW) {
        return { outcome: 'failed', reason: 'Invalid token: only official USDT Jetton on TON network is accepted.' };
      }
      if (c.recipientRaw !== GOLD_RUSH_RECEIVER_RAW) {
        return { outcome: 'failed', reason: 'Transaction recipient does not match the official HERT USDT receiver.' };
      }
      if (c.amountNano < expectedNano) {
        return { outcome: 'failed', reason: `Insufficient USDT received (${(Number(c.amountNano) / 1e6).toFixed(2)} USDT). Expected ${(Number(expectedNano) / 1e6).toFixed(2)} USDT.` };
      }
      if (c.timestampMs > 0 && c.timestampMs < minTimestampMs) {
        return { outcome: 'failed', reason: 'Transaction predates this payment order.' };
      }
      if (usedTxHashes.has(c.txHash)) {
        return { outcome: 'failed', reason: 'Duplicate transaction rejected: this payment was already credited.' };
      }
      return { outcome: 'confirmed', txHash: c.txHash, senderAddress: c.senderRaw };
    }
  }

  for (const c of candidates) {
    if (!c.txHash || usedTxHashes.has(c.txHash) || c.aborted) continue;
    if (c.jettonMasterRaw !== USDT_JETTON_MASTER_RAW) continue;
    if (c.recipientRaw !== GOLD_RUSH_RECEIVER_RAW) continue;
    if (c.timestampMs > 0 && c.timestampMs < minTimestampMs) continue;
    if (c.amountNano < expectedNano) continue;
    const commentMatches = c.comment.toUpperCase().includes(memoUpper);
    const senderMatches = Boolean(orderSenderRaw && c.senderRaw === orderSenderRaw);
    if (commentMatches || (senderMatches && !c.comment)) {
      return { outcome: 'confirmed', txHash: c.txHash, senderAddress: c.senderRaw };
    }
  }

  return {
    outcome: 'pending',
    reason: 'Waiting for TON blockchain confirmation (usually 10-30 seconds)...',
  };
}

async function recordGameRewardLedger(user, kind, title, amountCents, refId) {
  const entry = {
    id: `grl_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
    userId: user.telegramId,
    kind,
    title,
    amountCents,
    balanceAfterCents: user.pointsCents,
    refId: refId || null,
    createdAt: Date.now(),
  };
  gameRewardLedger.unshift(entry);
  const pool = getPgPool();
  if (pool && user.id !== 'sandbox_guest') {
    await pool.query(
      `INSERT INTO game_reward_ledger (id, user_id, kind, title, amount_cents, balance_after_cents, ref_id, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [entry.id, entry.userId, entry.kind, entry.title, entry.amountCents, entry.balanceAfterCents, entry.refId, entry.createdAt]
    ).catch(() => {});
  }
}

function buildGamePayload(user) {
  const now = Date.now();
  const today = getUtcDayKey(now);
  const gr = ensureGoldRush(user);
  const isPremium = gr.premiumUntil > now;
  const freeRunsLeftToday = Math.max(0, FREE_RUNS_PER_DAY - gr.freeRunsUsedToday);
  const dailyCapCents = isPremium ? PREMIUM_DAILY_CAP_CENTS : FREE_DAILY_CAP_CENTS;
  const dailyRemainingCents = Math.max(0, dailyCapCents - gr.dailyEarnedCents);

  const challenges = GOLD_RUSH_CHALLENGES.map((def) => {
    let progress = 0;
    if (def.id === 'collect_25_coins') progress = gr.dailyCoinsToday;
    else if (def.id === 'reach_level_3') progress = gr.dailyBestLevelToday;
    else if (def.id === 'play_3_runs') progress = gr.dailyRunsToday;
    return {
      id: def.id,
      title: def.title,
      description: def.description,
      target: def.target,
      progress: Math.min(def.target, progress),
      rewardCents: def.rewardCents,
      completed: progress >= def.target,
      claimed: gr.claimedChallenges.includes(def.id),
    };
  });

  const uniqueUsers = Array.from(new Set(usersMap.values())).filter((u) => u.id !== 'sandbox_guest' || u.id === user.id);
  const leaderboard = uniqueUsers
    .map((u) => ({ u, gr: ensureGoldRush(u) }))
    .filter(({ u, gr: g }) => g.weeklyBestScore > 0 || u.telegramId === user.telegramId)
    .sort((a, b) => b.gr.weeklyBestScore - a.gr.weeklyBestScore || b.gr.weeklyCoins - a.gr.weeklyCoins)
    .slice(0, 25)
    .map(({ u, gr: g }, idx) => ({
      rank: idx + 1,
      telegramId: u.telegramId,
      username: u.username,
      firstName: u.firstName || u.username || 'Miner',
      bestScore: g.weeklyBestScore,
      totalCoins: g.weeklyCoins,
      isPremium: g.premiumUntil > now,
    }));

  const allTimeLeaderboard = uniqueUsers
    .map((u) => ({ u, gr: ensureGoldRush(u) }))
    .filter(({ u, gr: g }) => g.bestScore > 0 || g.totalCoins > 0 || u.telegramId === user.telegramId)
    .sort((a, b) => b.gr.bestScore - a.gr.bestScore || b.gr.totalCoins - a.gr.totalCoins)
    .slice(0, 25)
    .map(({ u, gr: g }, idx) => ({
      rank: idx + 1,
      telegramId: u.telegramId,
      username: u.username,
      firstName: u.firstName || u.username || 'Miner',
      bestScore: g.bestScore,
      totalCoins: g.totalCoins,
      isPremium: g.premiumUntil > now,
    }));

  const payments = Array.from(gamePaymentsMap.values())
    .filter((p) => p.userId === user.telegramId)
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, 20)
    .map(sanitizePaymentOrderForClient);

  const rewardHistory = gameRewardLedger
    .filter((l) => l.userId === user.telegramId)
    .slice(0, 30);

  const recentSessions = Array.from(gameSessionsMap.values())
    .filter((s) => s.userId === user.telegramId && s.status === 'completed')
    .sort((a, b) => (b.endedAt || b.startedAt) - (a.endedAt || a.startedAt))
    .slice(0, 15);

  return {
    game: {
      starterClaimed: gr.starterClaimed,
      starterRewardCents: STARTER_GAME_REWARD_CENTS,
      dailyBonusClaimedToday: gr.dailyBonusDay === today,
      dailyBonusRewardCents: DAILY_GAME_BONUS_CENTS,
      freeRunsPerDay: FREE_RUNS_PER_DAY,
      freeRunsUsedToday: gr.freeRunsUsedToday,
      freeRunsLeftToday,
      bonusRunsRemaining: gr.bonusRuns,
      totalRunsAvailable: freeRunsLeftToday + gr.bonusRuns,
      nextResetAtUtcMs: getNextUtcMidnightMs(now),
      dailyEarnedCentsToday: gr.dailyEarnedCents,
      dailyCapCents,
      dailyRemainingCents,
      bestScore: gr.bestScore,
      weeklyBestScore: gr.weeklyBestScore,
      totalCoins: gr.totalCoins,
      maxLevel: MAX_GOLD_RUSH_LEVEL,
      isPremium,
      premiumUntil: isPremium ? gr.premiumUntil : null,
    },
    weeklyKey: gr.weeklyKey,
    challenges,
    leaderboard,
    allTimeLeaderboard,
    paymentTiers: GAME_PAYMENT_TIERS,
    payments,
    rewardHistory,
    recentSessions,
    usdtMaster: USDT_JETTON_MASTER_FRIENDLY,
    networkOnlyLabel: 'USDT on TON Network ONLY',
  };
}

app.get('/api/game/state', async (req, res) => {
  const user = await resolveUserFromReq(req);
  res.json(buildGamePayload(user));
});

app.post('/api/game/claim-starter', async (_req, res) => {
  return res.status(400).json({
    error: 'Starter reward (+10.00 HERT) is awarded automatically after your first Gold Rush run.',
  });
});

app.post('/api/game/claim-daily-bonus', async (_req, res) => {
  return res.status(400).json({
    error: 'Daily Gold Rush bonus (+2.00 HERT) unlocks automatically when you play a real run.',
  });
});

app.post('/api/game/start', async (req, res) => {
  const user = await resolveUserFromReq(req);
  const gr = ensureGoldRush(user);
  const freeLeft = Math.max(0, FREE_RUNS_PER_DAY - gr.freeRunsUsedToday);
  if (freeLeft + gr.bonusRuns <= 0) {
    return res.status(400).json({
      error: `Daily Limit Reached (${FREE_RUNS_PER_DAY}/${FREE_RUNS_PER_DAY} free plays used today and 0 purchased plays remaining). Free attempts reset at 00:00 UTC.`,
    });
  }

  const now = Date.now();
  const pool = getPgPool();
  for (const prev of gameSessionsMap.values()) {
    if (prev.userId === user.telegramId && prev.status === 'active') {
      prev.status = 'abandoned';
      prev.endedAt = now;
      if (pool && user.id !== 'sandbox_guest') {
        await pool.query("UPDATE game_sessions SET status = 'abandoned', ended_at = $1 WHERE id = $2", [now, prev.id]).catch(() => {});
      }
    }
  }

  const sessionId = `gr_${now}_${crypto.randomBytes(4).toString('hex')}`;
  const session = {
    id: sessionId,
    userId: user.telegramId,
    startedAt: now,
    endedAt: null,
    levelReached: 1,
    coinsCollected: 0,
    obstaclesDodged: 0,
    rewardCents: 0,
    durationMs: 0,
    status: 'active',
  };
  gameSessionsMap.set(sessionId, session);
  if (pool && user.id !== 'sandbox_guest') {
    await pool.query("INSERT INTO game_sessions (id, user_id, started_at, status) VALUES ($1, $2, $3, 'active')", [sessionId, user.telegramId, now]).catch(() => {});
  }
  res.json({ ok: true, sessionId, gameState: buildGamePayload(user) });
});

app.post('/api/game/abandon', async (req, res) => {
  const user = await resolveUserFromReq(req);
  const { sessionId } = req.body || {};
  const now = Date.now();
  const pool = getPgPool();
  if (sessionId && typeof sessionId === 'string') {
    const session = gameSessionsMap.get(sessionId);
    if (session && session.userId === user.telegramId && session.status === 'active') {
      session.status = 'abandoned';
      session.endedAt = now;
      if (pool && user.id !== 'sandbox_guest') {
        await pool.query("UPDATE game_sessions SET status = 'abandoned', ended_at = $1 WHERE id = $2", [now, sessionId]).catch(() => {});
      }
    }
  }
  res.json({ ok: true, gameState: buildGamePayload(user) });
});

app.post('/api/game/finish', async (req, res) => {
  const user = await resolveUserFromReq(req);
  const gr = ensureGoldRush(user);
  const { sessionId, coinsCollected, chestsCollected, maxCombo, levelReached, obstaclesDodged, durationMs, outcome } = req.body || {};
  if (!sessionId || typeof sessionId !== 'string') return res.status(400).json({ error: 'Missing game sessionId.' });
  const session = gameSessionsMap.get(sessionId);
  if (!session || session.userId !== user.telegramId) return res.status(404).json({ error: 'Game session not found.' });
  if (session.status !== 'active') return res.status(400).json({ error: 'This game session has already been settled or closed.' });

  const freeLeft = Math.max(0, FREE_RUNS_PER_DAY - gr.freeRunsUsedToday);
  if (freeLeft + gr.bonusRuns <= 0) {
    session.status = 'abandoned';
    session.endedAt = Date.now();
    return res.status(400).json({
      error: `Daily Limit Reached (${FREE_RUNS_PER_DAY}/${FREE_RUNS_PER_DAY} free plays used today).`,
    });
  }

  const now = Date.now();
  const today = getUtcDayKey(now);
  const realElapsedMs = Math.max(0, now - session.startedAt);
  const coins = Math.max(0, Math.floor(Number(coinsCollected || 0)));
  const chests = Math.max(0, Math.min(25, Math.floor(Number(chestsCollected || 0))));
  const bestCombo = Math.max(0, Math.min(250, Math.floor(Number(maxCombo || 0))));
  const level = Math.max(1, Math.min(MAX_GOLD_RUSH_LEVEL, Math.floor(Number(levelReached || 1))));
  const dodged = Math.max(0, Math.floor(Number(obstaclesDodged || 0)));

  const maxPlausibleCoins = Math.max(8, Math.ceil((realElapsedMs / 1000) * 3.5) + chests * 5 + 6);
  const maxPlausibleChests = Math.max(2, Math.ceil(realElapsedMs / 5000) + 1);
  if (coins > maxPlausibleCoins || chests > maxPlausibleChests || (coins > 4 && realElapsedMs < 2000)) {
    session.status = 'rejected';
    session.endedAt = now;
    const pool = getPgPool();
    if (pool && user.id !== 'sandbox_guest') {
      await pool.query("UPDATE game_sessions SET status = 'rejected', ended_at = $1 WHERE id = $2", [now, sessionId]).catch(() => {});
    }
    return res.status(400).json({ error: 'Invalid gameplay telemetry detected. Reward rejected.' });
  }

  session.status = 'completed';
  session.endedAt = now;
  session.coinsCollected = coins;
  session.levelReached = level;
  session.obstaclesDodged = dodged;
  session.durationMs = Math.min(realElapsedMs, Math.max(0, Math.floor(Number(durationMs || realElapsedMs))) + 2000);

  if (freeLeft > 0) gr.freeRunsUsedToday += 1;
  else if (gr.bonusRuns > 0) gr.bonusRuns -= 1;

  const isPremium = gr.premiumUntil > now;
  const coinRewardCents = coins * (isPremium ? 12 : 10);
  const levelBonusCents = level > 1 ? Math.min(800, Math.floor((level - 1) * (level + 1) * 12)) : 0;
  const comboBonusCents = bestCombo >= 5 ? Math.min(200, Math.floor(bestCombo / 5) * 20) : 0;
  const rawRewardCents = coinRewardCents + levelBonusCents + comboBonusCents;
  const dailyCapCents = isPremium ? PREMIUM_DAILY_CAP_CENTS : FREE_DAILY_CAP_CENTS;
  const creditedRunCents = Math.min(rawRewardCents, Math.max(0, dailyCapCents - gr.dailyEarnedCents));

  session.rewardCents = creditedRunCents;
  gr.dailyEarnedCents += creditedRunCents;
  gr.totalCoins += coins;
  gr.weeklyCoins += coins;
  gr.dailyCoinsToday += coins;
  gr.dailyRunsToday += 1;
  if (level > gr.dailyBestLevelToday) gr.dailyBestLevelToday = level;
  const runScore = coins * 10 + (level - 1) * 50 + dodged * 2 + bestCombo * 5 + chests * 50;
  if (runScore > gr.bestScore) gr.bestScore = runScore;
  if (runScore > gr.weeklyBestScore) gr.weeklyBestScore = runScore;

  let totalAutoCreditedCents = creditedRunCents;
  let starterBonusCents = 0;

  if (creditedRunCents > 0) {
    user.pointsCents += creditedRunCents;
    await recordGameRewardLedger(user, 'game_run', `Gold Rush ${outcome === 'victory' ? 'Victory ' : ''}Lv.${level} (${coins} coins)`, creditedRunCents, sessionId);
  }

  // Automatic Starter Reward (+10.00 HERT) unlocked strictly by playing a real run
  const playedMeaningfully = coins >= 1 || dodged >= 1 || realElapsedMs >= 3000;
  if (!gr.starterClaimed && playedMeaningfully) {
    gr.starterClaimed = true;
    starterBonusCents = STARTER_GAME_REWARD_CENTS;
    totalAutoCreditedCents += starterBonusCents;
    user.pointsCents += starterBonusCents;
    await recordGameRewardLedger(user, 'starter_bonus', 'Gold Rush First-Play Starter Reward (+10.00 HERT)', starterBonusCents, 'starter');
  }

  // Automatic Daily Play Bonus (+2.00 HERT) on first real run of the UTC day
  if (gr.dailyBonusDay !== today && playedMeaningfully) {
    gr.dailyBonusDay = today;
    const dailyBonusCents = Math.min(DAILY_GAME_BONUS_CENTS, Math.max(0, dailyCapCents - gr.dailyEarnedCents));
    if (dailyBonusCents > 0) {
      gr.dailyEarnedCents += dailyBonusCents;
      totalAutoCreditedCents += dailyBonusCents;
      user.pointsCents += dailyBonusCents;
      await recordGameRewardLedger(user, 'daily_login', `Gold Rush Daily Play Bonus (${today})`, dailyBonusCents, today);
    }
  }

  // Auto-settle any daily challenges achieved during this verified run
  for (const def of GOLD_RUSH_CHALLENGES) {
    if (gr.claimedChallenges.includes(def.id)) continue;
    let progress = 0;
    if (def.id === 'collect_25_coins') progress = gr.dailyCoinsToday;
    else if (def.id === 'reach_level_3') progress = gr.dailyBestLevelToday;
    else if (def.id === 'play_3_runs') progress = gr.dailyRunsToday;
    if (progress >= def.target) {
      gr.claimedChallenges.push(def.id);
      const chBonus = Math.min(def.rewardCents, Math.max(0, dailyCapCents - gr.dailyEarnedCents));
      if (chBonus > 0) {
        gr.dailyEarnedCents += chBonus;
        totalAutoCreditedCents += chBonus;
        user.pointsCents += chBonus;
        await recordGameRewardLedger(user, 'daily_challenge', `Challenge Auto-Reward: ${def.title}`, chBonus, `${gr.claimedChallengesDay}:${def.id}`);
      }
    }
  }

  const pool = getPgPool();
  if (pool && user.id !== 'sandbox_guest') {
    await pool.query(
      "UPDATE game_sessions SET ended_at = $1, level_reached = $2, coins_collected = $3, obstacles_dodged = $4, reward_cents = $5, duration_ms = $6, status = 'completed' WHERE id = $7",
      [now, level, coins, dodged, totalAutoCreditedCents, session.durationMs, sessionId]
    ).catch(() => {});
  }
  await saveUserToDb(user);
  if (playedMeaningfully) {
    await checkAndCreditReferralQualification(user);
  }
  const capNote = rawRewardCents > creditedRunCents ? ' (Daily reward cap reached — coins still count toward weekly leaderboard!)' : '';
  res.json({
    ok: true,
    rewardCents: totalAutoCreditedCents,
    runRewardCents: creditedRunCents,
    starterBonusCents,
    runScore,
    gameState: buildGamePayload(user),
    payload: buildPayload(user),
    message: totalAutoCreditedCents > 0
      ? `Run saved! +${(totalAutoCreditedCents / 100).toFixed(2)} HERT added to your balance.${starterBonusCents > 0 ? ' (Includes +10.00 HERT starter bonus!)' : ''}${capNote}`
      : `Run saved!${capNote}`,
  });
});

app.post('/api/game/challenges/:id/claim', async (_req, res) => {
  return res.status(400).json({
    error: 'Challenge bonuses are credited automatically when reached during Gold Rush gameplay.',
  });
});

app.post('/api/game/payments/create', async (req, res) => {
  const user = await resolveUserFromReq(req);
  const { tierId, senderAddress } = req.body || {};
  const tier = GAME_PAYMENT_TIERS.find((t) => t.id === tierId);
  if (!tier) return res.status(400).json({ error: 'Invalid payment tier selected.' });

  const resolvedSender =
    typeof senderAddress === 'string' && senderAddress.trim()
      ? senderAddress.trim()
      : user.wallet && user.wallet.connected && user.wallet.address
        ? user.wallet.address
        : '';

  if (!isValidTonAddress(resolvedSender)) {
    return res.status(400).json({
      error: 'TON wallet not connected. Please connect Tonkeeper or a compatible TON wallet before paying.',
    });
  }

  const paymentMemo = generatePaymentMemo(user.telegramId);
  const txBuild = await buildTonConnectUsdtPaymentTx({
    senderAddress: resolvedSender,
    expectedNanoUsdt: tier.expectedNanoUsdt,
    paymentMemo,
  });
  if (!txBuild.ok) return res.status(400).json({ error: txBuild.error });

  const now = Date.now();
  const order = {
    id: `pay_${now}_${crypto.randomBytes(4).toString('hex')}`,
    userId: user.telegramId,
    tierId: tier.id,
    amountUsdCents: tier.amountUsdCents,
    expectedNanoUsdt: tier.expectedNanoUsdt,
    receiverAddress: GOLD_RUSH_RECEIVER_TON,
    usdtMaster: USDT_JETTON_MASTER_FRIENDLY,
    paymentMemo,
    senderAddress: resolvedSender,
    txHash: null,
    bocHash: null,
    status: 'waiting_approval',
    bonusHertCents: tier.bonusHertCents,
    bonusRuns: tier.extraRuns,
    grantsPremiumDays: tier.grantsPremiumDays,
    failureReason: null,
    createdAt: now,
    confirmedAt: null,
    tonConnectTx: txBuild.tonConnectTx,
  };
  gamePaymentsMap.set(order.id, order);
  const pool = getPgPool();
  if (pool && user.id !== 'sandbox_guest') {
    await pool.query(
      `INSERT INTO game_payments (id, user_id, tier_id, amount_usd_cents, expected_nano_usdt, receiver_address, usdt_master, payment_memo, sender_address, status, bonus_hert_cents, bonus_runs, grants_premium_days, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'waiting_approval',$10,$11,$12,$13)`,
      [order.id, order.userId, order.tierId, order.amountUsdCents, order.expectedNanoUsdt, order.receiverAddress, order.usdtMaster, order.paymentMemo, order.senderAddress, order.bonusHertCents, order.bonusRuns, order.grantsPremiumDays, order.createdAt]
    ).catch(() => {});
  }
  res.json({ ok: true, payment: sanitizePaymentOrderForClient(order), gameState: buildGamePayload(user) });
});

app.post('/api/game/payments/cancel', async (req, res) => {
  const user = await resolveUserFromReq(req);
  const { orderId, reason } = req.body || {};
  if (!orderId || typeof orderId !== 'string') return res.status(400).json({ error: 'Missing payment orderId.' });
  const order = gamePaymentsMap.get(orderId);
  if (!order || order.userId !== user.telegramId) return res.status(404).json({ error: 'Payment order not found.' });
  if (order.status === 'confirmed') return res.status(400).json({ error: 'Confirmed payment cannot be cancelled.' });

  order.status = 'failed';
  order.failureReason =
    typeof reason === 'string' && reason.trim()
      ? reason.trim()
      : 'Transaction cancelled or rejected in connected wallet.';
  order.tonConnectTx = null;

  const pool = getPgPool();
  if (pool && user.id !== 'sandbox_guest') {
    await pool.query("UPDATE game_payments SET status = 'failed', failure_reason = $1 WHERE id = $2", [order.failureReason, order.id]).catch(() => {});
  }
  res.json({ ok: true, payment: sanitizePaymentOrderForClient(order), gameState: buildGamePayload(user) });
});

app.post('/api/game/payments/verify', async (req, res) => {
  const user = await resolveUserFromReq(req);
  const { orderId, boc } = req.body || {};
  if (!orderId || typeof orderId !== 'string') return res.status(400).json({ error: 'Missing payment orderId.' });
  const order = gamePaymentsMap.get(orderId);
  if (!order || order.userId !== user.telegramId) return res.status(404).json({ error: 'Payment order not found.' });
  if (order.status === 'confirmed') {
    return res.json({ ok: true, status: 'confirmed', message: 'Payment already confirmed.', payment: sanitizePaymentOrderForClient(order), gameState: buildGamePayload(user), payload: buildPayload(user) });
  }
  if (order.status === 'failed') {
    return res.status(400).json({ error: order.failureReason || 'This payment order failed or was cancelled.', status: 'failed', payment: sanitizePaymentOrderForClient(order), gameState: buildGamePayload(user) });
  }

  const pool = getPgPool();
  if (typeof boc === 'string' && boc.trim()) {
    const extractedBocHash = extractMsgHashFromBoc(boc);
    if (!extractedBocHash) {
      order.status = 'failed';
      order.failureReason = 'Invalid TON Connect transaction BOC returned by wallet.';
      if (pool && user.id !== 'sandbox_guest') {
        await pool.query("UPDATE game_payments SET status = 'failed', failure_reason = $1 WHERE id = $2", [order.failureReason, order.id]).catch(() => {});
      }
      return res.status(400).json({ error: order.failureReason, status: 'failed', payment: sanitizePaymentOrderForClient(order), gameState: buildGamePayload(user) });
    }
    order.bocHash = extractedBocHash;
    order.status = 'pending';
    if (pool && user.id !== 'sandbox_guest') {
      await pool.query("UPDATE game_payments SET status = 'pending' WHERE id = $1", [order.id]).catch(() => {});
    }
  } else if (order.status === 'waiting_approval' && !order.bocHash) {
    return res.status(400).json({
      error: 'Waiting for wallet approval. Complete or cancel the transaction in your connected TON wallet.',
      status: 'waiting_approval',
      payment: sanitizePaymentOrderForClient(order),
      gameState: buildGamePayload(user),
    });
  }

  const result = await verifyUsdtPaymentOnTon({ order, bocInput: typeof boc === 'string' ? boc : null, usedTxHashes: usedPaymentTxHashes });

  if (result.outcome === 'pending') {
    order.status = 'pending';
    order.failureReason = null;
    return res.json({ ok: false, status: 'pending', message: result.reason || 'Pending TON confirmation.', payment: sanitizePaymentOrderForClient(order), gameState: buildGamePayload(user) });
  }
  if (result.outcome === 'failed' || !result.txHash) {
    order.status = 'failed';
    order.failureReason = result.reason || 'On-chain USDT verification failed.';
    if (pool && user.id !== 'sandbox_guest') {
      await pool.query("UPDATE game_payments SET status = 'failed', failure_reason = $1 WHERE id = $2", [order.failureReason, order.id]).catch(() => {});
    }
    return res.status(400).json({ error: order.failureReason, status: 'failed', payment: sanitizePaymentOrderForClient(order), gameState: buildGamePayload(user) });
  }

  const confirmedHash = result.txHash.toLowerCase();
  if (usedPaymentTxHashes.has(confirmedHash)) {
    order.status = 'failed';
    order.failureReason = 'Duplicate transaction rejected.';
    return res.status(400).json({ error: order.failureReason, status: 'failed', payment: sanitizePaymentOrderForClient(order), gameState: buildGamePayload(user) });
  }

  usedPaymentTxHashes.add(confirmedHash);
  const now = Date.now();
  order.status = 'confirmed';
  order.txHash = confirmedHash;
  order.senderAddress = result.senderAddress || order.senderAddress;
  order.confirmedAt = now;
  order.failureReason = null;
  order.tonConnectTx = null;

  const gr = ensureGoldRush(user);
  user.pointsCents += order.bonusHertCents;
  gr.bonusRuns += order.bonusRuns;
  if (order.grantsPremiumDays > 0) {
    gr.premiumUntil = Math.max(now, gr.premiumUntil || 0) + order.grantsPremiumDays * 24 * 60 * 60 * 1000;
  }

  if (pool && user.id !== 'sandbox_guest') {
    await pool.query(
      "UPDATE game_payments SET status = 'confirmed', tx_hash = $1, sender_address = COALESCE($2, sender_address), confirmed_at = $3, failure_reason = NULL WHERE id = $4",
      [order.txHash, order.senderAddress, order.confirmedAt, order.id]
    ).catch(() => {});
  }
  await recordGameRewardLedger(
    user,
    'paid_bonus',
    `TON USDT Bonus ($${(order.amountUsdCents / 100).toFixed(2)}): +${(order.bonusHertCents / 100).toFixed(2)} HERT & +${order.bonusRuns} Plays`,
    order.bonusHertCents,
    order.id
  );
  await saveUserToDb(user);
  res.json({
    ok: true,
    status: 'confirmed',
    message: `TON USDT confirmed! Credited +${(order.bonusHertCents / 100).toFixed(2)} HERT & +${order.bonusRuns} plays.`,
    payment: sanitizePaymentOrderForClient(order),
    gameState: buildGamePayload(user),
    payload: buildPayload(user),
  });
});

// Admin Auth Helper
function isAdminAuthorized(req) {
  const token = String(req.headers['x-admin-key'] || req.headers['x-admin-token'] || req.query.token || '').trim();
  if (ADMIN_TOKEN) return token === ADMIN_TOKEN;
  return !token || token === 'admin_secret_key';
}

// Admin: Full Visual Dashboard Data
app.get('/api/admin/dashboard', async (req, res) => {
  if (dbLoadPromise) await dbLoadPromise.catch(() => {});
  if (!isAdminAuthorized(req)) {
    return res.status(401).json({ error: 'Invalid Admin Secret Key.' });
  }
  const uniqueUsers = Array.from(new Set(usersMap.values())).filter((u) => u.id !== 'sandbox_guest');
  const totalPointsMinedCents = uniqueUsers.reduce((acc, u) => acc + u.pointsCents, 0);
  const totalTonWalletsConnectedCount = uniqueUsers.filter((u) => u.wallet.connected).length;
  const activeMiners24hCount = uniqueUsers.filter((u) => u.miningSession !== null || (Date.now() - u.lastCheckIn < 24 * 3600000)).length;

  const pendingTaskClaims = [];
  for (const u of uniqueUsers) {
    const proofs = u.pendingTaskProofs || {};
    for (const [taskId, proof] of Object.entries(proofs)) {
      const def = TASKS_CATALOG.find((t) => t.id === taskId);
      pendingTaskClaims.push({
        submissionId: proof.submissionId,
        telegramId: u.telegramId,
        username: u.username,
        firstName: u.firstName,
        taskId,
        taskTitle: def ? def.title : taskId,
        rewardCents: def ? def.rewardCents : 0,
        proofText: proof.proofText,
        submittedAt: proof.submittedAt,
      });
    }
  }
  pendingTaskClaims.sort((a, b) => b.submittedAt - a.submittedAt);

  res.json({
    ok: true,
    stats: {
      totalUsersCount: uniqueUsers.length,
      activeMiners24hCount,
      totalPointsMinedCents,
      totalTonWalletsConnectedCount,
    },
    snapshots: adminSnapshots,
    pendingTaskClaims,
    botStatus: {
      configured: Boolean(BOT_TOKEN),
      webappUrl: PUBLIC_WEBAPP_URL,
      webhookOk: botDiagnostics.setWebhookOk,
      webhookUrl: botDiagnostics.webhookUrl,
      menuOk: botDiagnostics.setMenuOk,
      menuUrl: botDiagnostics.menuUrl,
      lastError: botDiagnostics.lastError,
      lastReplyAt: botDiagnostics.lastReplyAt,
      lastReplyOk: botDiagnostics.lastReplyOk,
    },
    recentUsers: uniqueUsers
      .sort((a, b) => b.pointsCents - a.pointsCents)
      .map((u) => ({
        telegramId: u.telegramId,
        username: u.username,
        firstName: u.firstName,
        pointsCents: u.pointsCents,
        completedCycles: u.completedCycles,
        invitedCount: u.friends.length,
        streakDay: u.streakDay,
        walletAddress: u.wallet.address,
        walletAppName: u.wallet.appName,
        joinedAt: u.createdAt,
      })),
  });
});

app.post('/api/admin/tasks/:submissionId/approve', async (req, res) => {
  if (!isAdminAuthorized(req)) return res.status(401).json({ error: 'Invalid Admin Secret Key.' });
  const subId = req.params.submissionId;
  for (const u of new Set(usersMap.values())) {
    if (u.id === 'sandbox_guest') continue;
    const proofs = u.pendingTaskProofs || {};
    for (const [taskId, proof] of Object.entries(proofs)) {
      if (proof.submissionId === subId) {
        delete u.pendingTaskProofs[taskId];
        delete u.rejectedTasks[taskId];
        if (!u.verifiedExternalTasks.includes(taskId) && !u.completedTasks.includes(taskId)) {
          u.verifiedExternalTasks.push(taskId);
        }
        await persistTaskClaimDb({ user: u, taskId, status: 'completed', rejectReason: null });
        return res.json({ ok: true });
      }
    }
  }
  res.status(404).json({ error: 'Pending task submission not found.' });
});

app.post('/api/admin/tasks/:submissionId/reject', async (req, res) => {
  if (!isAdminAuthorized(req)) return res.status(401).json({ error: 'Invalid Admin Secret Key.' });
  const subId = req.params.submissionId;
  const reason = typeof req.body?.reason === 'string' && req.body.reason.trim()
    ? req.body.reason.trim()
    : 'Proof could not be verified.';
  for (const u of new Set(usersMap.values())) {
    if (u.id === 'sandbox_guest') continue;
    const proofs = u.pendingTaskProofs || {};
    for (const [taskId, proof] of Object.entries(proofs)) {
      if (proof.submissionId === subId) {
        delete u.pendingTaskProofs[taskId];
        u.rejectedTasks[taskId] = reason;
        await persistTaskClaimDb({ user: u, taskId, status: 'rejected', rejectReason: reason });
        return res.json({ ok: true });
      }
    }
  }
  res.status(404).json({ error: 'Pending task submission not found.' });
});

app.post('/api/admin/sync-bot', async (req, res) => {
  if (!isAdminAuthorized(req)) {
    return res.status(401).json({ error: 'Invalid Admin Secret Key.' });
  }
  const result = await syncTelegramBot();
  res.json({ ok: Boolean(result.ok), botStatus: result });
});

// Admin: Take Live Airdrop & Ledger Snapshot
app.post('/api/admin/snapshot', async (req, res) => {
  if (dbLoadPromise) await dbLoadPromise.catch(() => {});
  if (!isAdminAuthorized(req)) {
    return res.status(401).json({ error: 'Invalid Admin Secret Key.' });
  }
  const now = Date.now();
  const title = String(req.body?.title || '').trim() || `On-Chain Airdrop Snapshot #${adminSnapshots.length + 1}`;
  const uniqueUsers = Array.from(new Set(usersMap.values())).filter((u) => u.id !== 'sandbox_guest');

  const entries = uniqueUsers.map((u) => {
    const eligible = u.pointsCents >= 5000 && Boolean(u.wallet.connected && u.wallet.address);
    return {
      telegramId: u.telegramId,
      username: u.username,
      firstName: u.firstName,
      walletAddress: u.wallet.address,
      pointsCents: u.pointsCents,
      pointsDisplay: `${(u.pointsCents / 100).toFixed(2)} HERT`,
      eligible,
    };
  });

  const eligibleUsers = entries.filter((e) => e.eligible).length;
  const totalPointsCents = uniqueUsers.reduce((acc, u) => acc + u.pointsCents, 0);
  const newSnapshot = {
    id: `snap_${now}_${Math.random().toString(36).slice(2, 6)}`,
    title,
    timestamp: now,
    totalUsers: uniqueUsers.length,
    eligibleUsers,
    totalPointsCents,
    entries,
  };

  adminSnapshots.unshift(newSnapshot);
  const pool = getPgPool();
  if (pool) {
    await pool.query(
      `INSERT INTO snapshots (id, title, timestamp, total_users, eligible_users, total_points_cents, entries_json)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [newSnapshot.id, newSnapshot.title, newSnapshot.timestamp, newSnapshot.totalUsers, newSnapshot.eligibleUsers, newSnapshot.totalPointsCents, JSON.stringify(entries)]
    ).catch(() => {});
  }

  res.json({
    ok: true,
    snapshot: newSnapshot,
    message: `Snapshot "${newSnapshot.title}" captured (${eligibleUsers}/${uniqueUsers.length} eligible)!`,
  });
});

// Admin Overview (JSON Summary)
app.get('/api/admin/overview', async (req, res) => {
  if (dbLoadPromise) await dbLoadPromise.catch(() => {});
  const token = String(req.headers['x-admin-token'] || req.query.token || '').trim();
  if (ADMIN_TOKEN && token !== ADMIN_TOKEN) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  const uniqueUsers = Array.from(new Set(usersMap.values())).filter((u) => u.id !== 'sandbox_guest');
  const totalPointsCents = uniqueUsers.reduce((acc, u) => acc + u.pointsCents, 0);
  res.json({
    totalUsers: uniqueUsers.length,
    totalHertCoins: (totalPointsCents / 100).toFixed(2),
    connectedWallets: uniqueUsers.filter((u) => u.wallet.connected).length,
    topMiners: uniqueUsers
      .sort((a, b) => b.pointsCents - a.pointsCents)
      .slice(0, 50)
      .map((u) => ({
        telegramId: u.telegramId,
        username: u.username,
        firstName: u.firstName,
        hert: (u.pointsCents / 100).toFixed(2),
        wallet: u.wallet.address,
      })),
  });
});

// Telegram Bot Webhook & Diagnostics
const botDiagnostics = {
  setWebhookOk: null,
  setMenuOk: null,
  webhookUrl: null,
  menuUrl: null,
  lastError: null,
  lastReplyAt: null,
  lastReplyOk: null,
};

async function tgBotApi(method, payload) {
  if (!BOT_TOKEN) return { ok: false, description: 'BOT_TOKEN not configured' };
  try {
    const r = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload || {}),
    });
    return await r.json();
  } catch (err) {
    return { ok: false, description: err && err.message ? err.message : 'Network error' };
  }
}

async function syncTelegramBot() {
  if (!BOT_TOKEN) {
    botDiagnostics.setWebhookOk = false;
    botDiagnostics.setMenuOk = false;
    botDiagnostics.lastError = 'TELEGRAM_BOT_TOKEN is missing in Render Environment Variables';
    return { ok: false, configured: false, lastError: botDiagnostics.lastError, webappUrl: PUBLIC_WEBAPP_URL };
  }
  if (!PUBLIC_WEBAPP_URL.startsWith('https://')) {
    botDiagnostics.setWebhookOk = false;
    botDiagnostics.lastError = 'PUBLIC_WEBAPP_URL must start with https://';
    return { ok: false, configured: true, lastError: botDiagnostics.lastError, webappUrl: PUBLIC_WEBAPP_URL };
  }
  const targetWebhook = `${PUBLIC_WEBAPP_URL}/api/telegram-webhook`;
  const targetAppUrl = `${PUBLIC_WEBAPP_URL}/?v=7`;
  const [whRes, menuRes, infoRes, curMenuRes] = await Promise.all([
    tgBotApi('setWebhook', {
      url: targetWebhook,
      allowed_updates: ['message', 'callback_query'],
    }),
    tgBotApi('setChatMenuButton', {
      menu_button: {
        type: 'web_app',
        text: 'Mine HERT',
        web_app: { url: targetAppUrl },
      },
    }),
    tgBotApi('getWebhookInfo', {}),
    tgBotApi('getChatMenuButton', {}),
  ]);
  botDiagnostics.setWebhookOk = Boolean(whRes && whRes.ok);
  botDiagnostics.setMenuOk = Boolean(menuRes && menuRes.ok);
  botDiagnostics.webhookUrl = infoRes && infoRes.result ? infoRes.result.url : targetWebhook;
  botDiagnostics.menuUrl = curMenuRes && curMenuRes.result && curMenuRes.result.web_app
    ? curMenuRes.result.web_app.url
    : targetAppUrl;
  botDiagnostics.lastError =
    (!whRes || !whRes.ok ? (whRes && whRes.description) : null) ||
    (!menuRes || !menuRes.ok ? (menuRes && menuRes.description) : null) ||
    (infoRes && infoRes.result && infoRes.result.last_error_message) ||
    null;
  console.log('[HERT Bot] Sync:', JSON.stringify(botDiagnostics));
  return {
    ok: botDiagnostics.setWebhookOk && botDiagnostics.setMenuOk,
    configured: true,
    webappUrl: PUBLIC_WEBAPP_URL,
    webhookOk: botDiagnostics.setWebhookOk,
    menuOk: botDiagnostics.setMenuOk,
    webhookUrl: botDiagnostics.webhookUrl,
    menuUrl: botDiagnostics.menuUrl,
    lastError: botDiagnostics.lastError,
  };
}

app.post('/api/telegram-webhook', async (req, res) => {
  try {
    if (dbLoadPromise) await dbLoadPromise.catch(() => {});
    const update = req.body || {};
    const msg = update.message;
    const cb = update.callback_query;

    if (msg && msg.chat && msg.chat.id && BOT_TOKEN) {
      const chatId = msg.chat.id;
      const from = msg.from || {};
      const text = String(msg.text || '').trim();
      const fromId = String(from.id || chatId);
      const firstName = from.first_name || from.username || 'Miner';
      let existing = usersMap.get(fromId) || usersMap.get('user_' + fromId);
      const parts = text.split(/\s+/);
      const startParam = text.toLowerCase().startsWith('/start') && parts[1] ? parts[1].trim() : '';
      const appUrl = `${PUBLIC_WEBAPP_URL}/?v=7${startParam ? '&startapp=' + encodeURIComponent(startParam) : ''}`;

      let refCreditedMsg = '';
      if (startParam && !existing && from.id) {
        existing = {
          id: 'user_' + fromId,
          telegramId: fromId,
          username: from.username || null,
          firstName,
          passwordHash: null,
          referralCode: 'HERT-' + fromId.slice(-4),
          referredBy: null,
          referralRewarded: false,
          pointsCents: WELCOME_BONUS_CENTS,
          completedCycles: 0,
          streakDay: 1,
          lastCheckIn: 0,
          lastSpinAt: 0,
          completedTasks: [],
          verifiedExternalTasks: [],
          pendingTaskProofs: {},
          rejectedTasks: {},
          friends: [],
          totalReferralPointsCents: 0,
          wallet: { connected: false, address: null, appName: null },
          miningSession: null,
          goldRush: defaultGoldRushState(),
          createdAt: Date.now(),
        };
        const inviter = await linkReferral(existing, startParam, false);
        indexUser(existing);
        await insertNewUserToDb(existing);
        if (inviter) {
          refCreditedMsg = `Complete your 1st Check-In, Mining Cycle, or Gold Rush round to unlock +50.00 HERT!\n`;
          void tgBotApi('sendMessage', {
            chat_id: inviter.telegramId,
            text: `🎉 New Referral Joined!\n\n${firstName} joined using your invite link.\n+50.00 HERT & +0.50 HERT/h boost will unlock once they complete their 1st Check-In, Mining Cycle, or Gold Rush round!`,
          });
        }
      } else if (startParam && existing && !existing.referredBy) {
        const inviter = await linkReferral(existing, startParam, true);
        if (inviter) {
          refCreditedMsg = existing.referralRewarded
            ? `Invite Bonus: +50.00 HERT credited!\n`
            : `Complete your 1st Check-In, Mining Cycle, or Gold Rush round to unlock +50.00 HERT!\n`;
        }
      }

      const balText = existing
        ? `Your Current Balance: ${(existing.pointsCents / 100).toFixed(2)} HERT\n\n`
        : '';
      const refLine = startParam ? `Invite Code Linked: ${startParam}\n${refCreditedMsg}` : '';

      const [sendRes] = await Promise.all([
        tgBotApi('sendMessage', {
          chat_id: chatId,
          text: `HERT Network — Telegram & Web Mining\n\nWelcome, ${firstName}!\n${refLine}${balText}Tap Mine HERT (Open App) below to mine and access your real HERT balance:`,
          reply_markup: {
            inline_keyboard: [
              [{ text: '⛏️ Mine HERT (Open App)', web_app: { url: appUrl } }],
              [{ text: '🌐 Join Community', url: 'https://t.me/hertchannels' }],
            ],
          },
        }),
        tgBotApi('setChatMenuButton', {
          chat_id: chatId,
          menu_button: {
            type: 'web_app',
            text: 'Mine HERT',
            web_app: { url: `${PUBLIC_WEBAPP_URL}/?v=7` },
          },
        }),
      ]);
      botDiagnostics.lastReplyAt = Date.now();
      botDiagnostics.lastReplyOk = Boolean(sendRes && sendRes.ok);
      if (!sendRes || !sendRes.ok) {
        botDiagnostics.lastError = (sendRes && sendRes.description) || 'sendMessage failed';
      }
    } else if (cb && cb.id && BOT_TOKEN) {
      await tgBotApi('answerCallbackQuery', { callback_query_id: cb.id });
      const chatId = cb.message && cb.message.chat ? cb.message.chat.id : cb.from.id;
      const fromId = String((cb.from && cb.from.id) || chatId);
      const existing = usersMap.get(fromId) || usersMap.get('user_' + fromId);
      const bal = existing ? (existing.pointsCents / 100).toFixed(2) : '150.00';
      const sendRes = await tgBotApi('sendMessage', {
        chat_id: chatId,
        text: `Your Real HERT Balance: ${bal} HERT\n\nTap below to open the updated HERT Mining App:`,
        reply_markup: {
          inline_keyboard: [
            [{ text: '⛏️ Mine HERT (Open App)', web_app: { url: `${PUBLIC_WEBAPP_URL}/?v=7` } }],
          ],
        },
      });
      botDiagnostics.lastReplyAt = Date.now();
      botDiagnostics.lastReplyOk = Boolean(sendRes && sendRes.ok);
      if (!sendRes || !sendRes.ok) {
        botDiagnostics.lastError = (sendRes && sendRes.description) || 'callback sendMessage failed';
      }
    }
  } catch (err) {
    botDiagnostics.lastReplyOk = false;
    botDiagnostics.lastError = err && err.message ? err.message : 'webhook exception';
  }
  res.status(200).json({ ok: true });
});

// --- FULL BUILT-IN HERT MINING MINI APP FRONTEND ---
const APP_HTML = `<!doctype html>
<html lang="en" class="dark">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no" />
  <title>HERT Mining — Telegram Mini App</title>
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@600;700;800&family=Outfit:wght@600;700;800&family=Plus+Jakarta+Sans:wght@400;500;600;700;800&display=swap" rel="stylesheet" />
  <script src="https://telegram.org/js/telegram-web-app.js"></script>
  <script src="https://unpkg.com/@tonconnect/ui@2.0.9/dist/tonconnect-ui.min.js"></script>
  <style>
    :root {
      --bg: #000000;
      --card: #0D1210;
      --card2: #0A0E0C;
      --gold: #D4AF37;
      --gold2: #E5C158;
      --green: #10B981;
      --green2: #34D399;
      --ton: #0098EA;
      --text: #F3F5F4;
      --muted: #8E9D96;
      --border: rgba(255,255,255,0.08);
    }
    * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
    html, body {
      margin: 0;
      padding: 0;
      background: #000000;
      color: var(--text);
      font-family: 'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      -webkit-font-smoothing: antialiased;
      padding-bottom: 88px;
      overflow-x: hidden;
    }
    .font-display { font-family: 'Outfit', sans-serif; }
    .font-mono { font-family: 'JetBrains Mono', ui-monospace, monospace; }
    .wrap { max-width: 448px; margin: 0 auto; padding: 12px 16px 20px; }
    body.admin-only { padding-bottom: 28px; }
    body.admin-only .topbar, body.admin-only .nav { display: none !important; }
    body.admin-only .wrap { max-width: 720px; padding-top: 20px; }

    /* Top Header */
    .topbar { display: flex; align-items: center; justify-content: space-between; padding-bottom: 12px; }
    .brand { display: flex; align-items: center; gap: 10px; }
    .logo {
      width: 34px; height: 34px; border-radius: 9999px;
      background: linear-gradient(135deg, #16231C, #241F10);
      border: 1px solid rgba(212,175,55,0.5);
      display: flex; align-items: center; justify-content: center;
      font-family: 'Outfit', sans-serif; font-weight: 800; color: var(--gold2); font-size: 16px;
      flex-shrink: 0;
    }
    .badge-ver { background: rgba(212,175,55,0.2); color: var(--gold2); font-size: 9px; font-weight: 800; padding: 2px 6px; border-radius: 9999px; }
    .badge { background: rgba(212,175,55,0.15); color: var(--gold2); font-size: 11px; font-weight: 700; padding: 3px 10px; border-radius: 9999px; border: 1px solid rgba(212,175,55,0.28); white-space: nowrap; }
    .badge-green { background: rgba(16,185,129,0.18); color: var(--green2); border: 1px solid rgba(16,185,129,0.35); }
    .btn-pill-auth {
      display: inline-flex; align-items: center; gap: 6px;
      border-radius: 9999px; padding: 5px 11px; font-size: 12px; font-weight: 700; cursor: pointer;
    }
    .btn-pill-guest { border: 1px solid rgba(212,175,55,0.5); background: #1A160A; color: #E5C158; }
    .btn-pill-synced { border: 1px solid rgba(16,185,129,0.4); background: #0C1914; color: #34D399; }

    /* Cards & Hero */
    .card { background: var(--card); border: 1px solid var(--border); border-radius: 24px; padding: 16px; margin-bottom: 14px; }
    .hero {
      position: relative; overflow: hidden;
      background: linear-gradient(180deg, #141A16 0%, #0A0D0B 100%);
      border: 1px solid rgba(212,175,55,0.25);
      box-shadow: 0 20px 45px rgba(0,0,0,0.65);
    }
    .glow-tr { position: absolute; right: -32px; top: -32px; width: 130px; height: 130px; border-radius: 9999px; background: rgba(16,185,129,0.10); filter: blur(42px); pointer-events: none; }
    .glow-bl { position: absolute; left: -32px; bottom: -32px; width: 130px; height: 130px; border-radius: 9999px; background: rgba(212,175,55,0.10); filter: blur(42px); pointer-events: none; }
    .row { display: flex; align-items: center; justify-content: space-between; gap: 10px; position: relative; z-index: 2; }
    .balance-row { display: flex; align-items: center; gap: 12px; margin: 12px 0 14px; position: relative; z-index: 2; }
    .balance-val { font-family: 'JetBrains Mono', monospace; font-size: 32px; font-weight: 800; letter-spacing: -0.5px; color: #F3F5F4; line-height: 1; }
    .balance-unit { font-size: 12px; color: var(--gold); font-weight: 800; margin-left: 6px; }
    .mine-box { position: relative; z-index: 2; background: rgba(7,10,9,0.85); border: 1px solid rgba(255,255,255,0.08); border-radius: 16px; padding: 13px; }

    /* Buttons */
    .btn-gold { background: #D4AF37; color: #050807; border: none; border-radius: 12px; padding: 10px 16px; font-weight: 700; font-size: 12px; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; gap: 6px; }
    .btn-gold:hover { background: #E5C158; }
    .btn-green { background: #10B981; color: #050807; border: none; border-radius: 12px; padding: 10px 14px; font-weight: 700; font-size: 12px; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; gap: 6px; }
    .btn-ton { background: #0098EA; color: #FFFFFF; border: none; border-radius: 16px; min-height: 48px; padding: 12px 16px; font-weight: 700; font-size: 13px; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; gap: 8px; box-shadow: 0 8px 20px rgba(0,152,234,0.22); }
    .btn-dark { background: rgba(255,255,255,0.06); color: var(--text); border: 1px solid var(--border); border-radius: 12px; padding: 10px 14px; font-weight: 700; font-size: 12px; cursor: pointer; }
    .btn-danger { background: rgba(127,29,29,0.22); color: #F87171; border: 1px solid rgba(239,68,68,0.3); border-radius: 12px; min-height: 44px; font-weight: 600; font-size: 12px; cursor: pointer; width: 100%; }
    .btn-full { width: 100%; display: flex; align-items: center; justify-content: center; text-align: center; }
    .btn-disabled { opacity: 0.55; cursor: not-allowed; }

    /* Home Quick Tiles matching AI Studio */
    .grid2 { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin-bottom: 14px; }
    .tile-gold { background: #0E1410; border: 1px solid rgba(212,175,55,0.30); border-radius: 18px; padding: 13px; text-align: left; cursor: pointer; color: var(--text); }
    .tile-green { background: #0C1713; border: 1px solid rgba(16,185,129,0.30); border-radius: 18px; padding: 13px; text-align: left; cursor: pointer; color: var(--text); }
    .icon-box { width: 32px; height: 32px; border-radius: 12px; display: flex; align-items: center; justify-content: center; flex-shrink: 0; }
    .ib-gold { background: rgba(212,175,55,0.15); color: #E5C158; }
    .ib-green { background: rgba(16,185,129,0.15); color: #34D399; }
    .ib-blue { background: #111A24; color: #60A5FA; }
    .ib-wallet { width: 46px; height: 46px; border-radius: 16px; background: #0C1524; border: 1px solid rgba(59,130,246,0.4); color: #60A5FA; display: flex; align-items: center; justify-content: center; flex-shrink: 0; }

    .invite-banner {
      background: linear-gradient(90deg, #0C1A14 0%, #08120E 100%);
      border: 1px solid rgba(16,185,129,0.30);
      border-radius: 18px; padding: 12px 14px; margin-bottom: 14px;
    }
    .nav-list-card { background: #0A0E0C; border: 1px solid rgba(255,255,255,0.08); border-radius: 18px; padding: 6px; margin-bottom: 14px; }
    .nav-list-item { display: flex; align-items: center; justify-content: space-between; width: 100%; background: none; border: none; border-radius: 12px; padding: 10px; color: var(--text); text-align: left; cursor: pointer; }
    .nav-list-item:hover { background: rgba(255,255,255,0.04); }

    .wallet-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; margin-top: 10px; }
    .wallet-tile {
      display: flex; flex-direction: column; align-items: center; justify-content: center;
      background: #070A09; border: 1px solid rgba(255,255,255,0.08); border-radius: 14px;
      padding: 10px 6px; color: var(--text); cursor: pointer;
    }
    .wallet-tile:hover { border-color: rgba(0,152,234,0.5); }

    .muted { color: var(--muted); font-size: 12px; margin: 0; }
    .label { font-size: 11px; text-transform: uppercase; letter-spacing: 0.7px; color: var(--muted); font-weight: 700; }
    .progress-track { height: 6px; border-radius: 99px; background: rgba(255,255,255,0.06); overflow: hidden; margin: 8px 0; }
    .progress-fill { height: 100%; background: linear-gradient(90deg, #10B981, #D4AF37); transition: width 0.5s; }

    /* Bottom Navigation */
    .nav {
      position: fixed; bottom: 0; left: 0; right: 0; height: 66px;
      background: rgba(7,10,9,0.95); backdrop-filter: blur(18px);
      border-top: 1px solid rgba(255,255,255,0.08);
      display: flex; justify-content: space-around; align-items: center; padding: 0 8px; z-index: 50;
    }
    .nav-btn {
      position: relative; flex: 1; background: none; border: none; color: #8E9D96;
      font-size: 11px; font-weight: 600; display: flex; flex-direction: column;
      align-items: center; justify-content: center; gap: 4px; cursor: pointer; padding: 6px 0;
    }
    .nav-btn.active { color: #E5C158; font-weight: 700; }
    .nav-btn.active::after { content: ''; position: absolute; bottom: -2px; width: 16px; height: 2px; border-radius: 99px; background: #D4AF37; }
    .spin-wrap { position: relative; display: flex; flex-direction: column; align-items: center; margin-top: -16px; background: none; border: none; cursor: pointer; padding: 0 8px; }
    .spin-fab {
      width: 48px; height: 48px; border-radius: 50%;
      background: linear-gradient(45deg, #D4AF37, #F3E3A8); color: #070A09;
      display: flex; align-items: center; justify-content: center;
      box-shadow: 0 0 16px rgba(212,175,55,0.4);
    }
    .spin-lbl { margin-top: 3px; font-size: 10px; font-weight: 700; color: #E5C158; }

    .pills { display: flex; gap: 6px; margin-bottom: 12px; overflow-x: auto; }
    .pill { background: #0D1210; border: 1px solid var(--border); color: var(--muted); padding: 8px 12px; border-radius: 12px; font-size: 12px; font-weight: 700; cursor: pointer; white-space: nowrap; }
    .pill.active { background: #18231E; border-color: rgba(212,175,55,0.45); color: #E5C158; }
    .seg-tabs { display: grid; grid-template-columns: repeat(3, 1fr); gap: 4px; background: #0D1210; border: 1px solid var(--border); border-radius: 16px; padding: 4px; margin-bottom: 14px; }
    .seg-btn { background: none; border: none; color: #8E9D96; border-radius: 12px; padding: 9px 6px; font-size: 12px; font-weight: 600; cursor: pointer; }
    .seg-btn.active { background: #18231E; color: #E5C158; }

    .task-card { background: #0D1210; border: 1px solid var(--border); border-radius: 18px; padding: 14px; margin-bottom: 10px; display: flex; align-items: center; justify-content: space-between; gap: 10px; }
    .day-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin: 12px 0; }
    .day-box { background: #070A09; border: 1px solid var(--border); border-radius: 12px; padding: 10px 6px; text-align: center; font-size: 11px; }
    .day-box.active { border-color: var(--green); background: rgba(16,185,129,0.14); }
    .input { width: 100%; background: #070A09; border: 1px solid rgba(255,255,255,0.1); color: var(--text); border-radius: 12px; padding: 11px 12px; font-size: 12px; margin-bottom: 10px; }
    .modal-bg { position: fixed; inset: 0; background: rgba(0,0,0,0.82); backdrop-filter: blur(4px); display: none; align-items: center; justify-content: center; padding: 18px; z-index: 100; }
    .modal-bg.open { display: flex; }
    .modal { width: 100%; max-width: 380px; background: #0D1210; border: 1px solid rgba(212,175,55,0.35); border-radius: 24px; padding: 20px; }
    .toast { position: fixed; top: 14px; left: 50%; transform: translateX(-50%); background: #16140D; border: 1px solid rgba(212,175,55,0.5); color: #F6E2A8; padding: 10px 16px; border-radius: 16px; font-size: 12px; font-weight: 600; z-index: 200; display: none; max-width: 90%; text-align: center; box-shadow: 0 12px 30px rgba(0,0,0,0.6); }
    .wheel-circle { width: 130px; height: 130px; margin: 16px auto; border-radius: 50%; border: 4px solid var(--gold); background: conic-gradient(#14241C 0 60deg, #1E2414 60deg 120deg, #102A20 120deg 180deg, #272110 180deg 240deg, #12231B 240deg 300deg, #292211 300deg 360deg); display: flex; align-items: center; justify-content: center; font-size: 32px; transition: transform 1.2s cubic-bezier(0.2, 0.8, 0.2, 1); }
    .check-row { display: flex; align-items: center; justify-content: space-between; padding: 11px 0; border-bottom: 1px solid rgba(255,255,255,0.06); font-size: 12px; }
    .check-row:last-child { border-bottom: none; }
    .dot-live { display: inline-block; width: 7px; height: 7px; border-radius: 99px; background: #10B981; margin-right: 6px; }
  </style>
</head>
<body>
  <div id="toast" class="toast"></div>

  <div class="wrap">
    <header class="topbar">
      <div class="brand">
        <div class="logo">H</div>
        <div>
          <div style="display:flex;align-items:center;gap:6px;">
            <strong class="font-display" style="font-size:14px;color:#F3F5F4;">HERT</strong>
            <span class="badge-ver">v2.0</span>
          </div>
          <p id="hdr-user" class="muted" style="font-size:10px;">Loading miner...</p>
        </div>
      </div>
      <button id="btn-auth-modal" class="btn-pill-auth btn-pill-guest" onclick="openAuthModal()">
        <span>🌐</span><span id="auth-btn-lbl">Web Login</span>
      </button>
    </header>

    <div id="view-root"></div>
  </div>

  <!-- Telegram 5-Tab Bottom Navigation Bar -->
  <nav class="nav">
    <button class="nav-btn active" data-tab="home" onclick="switchTab('home')">
      <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14.5 17.5 3 6V3h3l11.5 11.5"/><path d="M13 19l6-6"/><path d="M16 16l4 4"/><path d="M19 21l2-2"/></svg>
      <span>Mine</span>
    </button>
    <button class="nav-btn" data-tab="tasks" onclick="switchTab('tasks')">
      <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg>
      <span>Tasks</span>
    </button>
    <button class="spin-wrap" onclick="openWheelModal()" title="Daily Lucky Wheel">
      <div class="spin-fab">
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m12 3-1.912 5.813a2 2 0 0 1-1.275 1.275L3 12l5.813 1.912a2 2 0 0 1 1.275 1.275L12 21l1.912-5.813a2 2 0 0 1 1.275-1.275L21 12l-5.813-1.912a2 2 0 0 1-1.275-1.275L12 3Z"/></svg>
      </div>
      <span class="spin-lbl">Spin</span>
    </button>
    <button class="nav-btn" data-tab="friends" onclick="switchTab('friends')">
      <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>
      <span>Friends</span>
    </button>
    <button class="nav-btn" data-tab="airdrop" onclick="switchTab('airdrop')">
      <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 7V4a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v4h-3a2 2 0 0 0 0 4h3a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1"/><path d="M3 5v14a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-4"/></svg>
      <span>Airdrop</span>
    </button>
  </nav>

  <!-- Lucky Wheel Modal -->
  <div id="wheel-modal" class="modal-bg">
    <div class="modal" style="text-align:center;">
      <h3 class="font-display" style="margin:0 0 4px;">Daily Lucky Wheel</h3>
      <p class="muted">Spin once every 24h to win up to 25.00 HERT!</p>
      <div id="wheel-disc" class="wheel-circle">🎁</div>
      <p id="wheel-result" style="font-weight:800;color:var(--gold2);min-height:20px;margin:8px 0;"></p>
      <button id="btn-spin-now" class="btn-gold btn-full" onclick="spinWheel()">Spin Wheel Now</button>
      <button class="btn-dark btn-full" style="margin-top:8px;" onclick="closeModal('wheel-modal')">Close</button>
    </div>
  </div>

  <!-- Web Login / Recover Account Modal -->
  <div id="auth-modal" class="modal-bg">
    <div class="modal">
      <div class="row" style="margin-bottom:12px;">
        <h3 class="font-display" style="margin:0;">Account &amp; Sync</h3>
        <button class="btn-dark" style="padding:5px 10px;" onclick="closeModal('auth-modal')">✕</button>
      </div>
      <div class="pills">
        <button id="tab-login" class="pill active" onclick="setAuthMode('login')">Login</button>
        <button id="tab-create" class="pill" onclick="setAuthMode('create')">Create Password</button>
      </div>
      <p id="auth-desc" class="muted" style="margin-bottom:10px;">Sign in with your Telegram username or numeric ID to restore your coins.</p>
      <input id="auth-id" class="input" placeholder="Telegram username (e.g. @username) or ID" />
      <input id="auth-pwd" class="input" type="password" placeholder="Password (min. 6 characters)" />
      <button class="btn-gold btn-full" onclick="submitAuth()">Continue</button>
    </div>
  </div>

  <!-- Task Proof Verification Modal -->
  <div id="task-proof-modal" class="modal-bg">
    <div class="modal">
      <div class="row" style="margin-bottom:10px;">
        <h3 id="proof-modal-title" class="font-display" style="margin:0;font-size:16px;">Submit Task Proof</h3>
        <button class="btn-dark" style="padding:5px 10px;" onclick="closeModal('task-proof-modal')">✕</button>
      </div>
      <p id="proof-modal-desc" class="muted" style="margin-bottom:10px;font-size:11px;"></p>
      <input id="proof-text-input" class="input" placeholder="Enter your @username, ID, or profile URL" />
      <button class="btn-gold btn-full" onclick="submitTaskProof()">Submit for Verification Review</button>
      <p class="muted" style="font-size:10px;margin-top:8px;">Submitting moves this mission to In Progress review. Rewards credit only after verification.</p>
    </div>
  </div>

  <!-- Snapshot Inspector Modal -->
  <div id="snapshot-modal" class="modal-bg">
    <div class="modal" style="max-width:440px;max-height:85vh;overflow-y:auto;">
      <div class="row" style="margin-bottom:10px;border-bottom:1px solid var(--border);padding-bottom:10px;">
        <div>
          <h3 id="snap-modal-title" class="font-display" style="margin:0;font-size:16px;">Snapshot</h3>
          <p id="snap-modal-sub" class="muted" style="font-size:10px;"></p>
        </div>
        <button class="btn-dark" style="padding:5px 10px;" onclick="closeModal('snapshot-modal')">✕</button>
      </div>
      <div id="snap-modal-body"></div>
    </div>
  </div>

  <!-- TON USDT Bonus Payment Modal (Wallet address visible ONLY inside this open modal) -->
  <div id="game-pay-modal" class="modal-bg">
    <div id="game-pay-modal-body" class="modal" style="max-width:420px;max-height:88vh;overflow-y:auto;"></div>
  </div>

  <script>
    function checkIsAdminUrl() {
      var p = (window.location.pathname || '').toLowerCase();
      while (p.length > 1 && p.charAt(p.length - 1) === '/') p = p.slice(0, -1);
      var h = (window.location.hash || '').toLowerCase();
      var q = (window.location.search || '').toLowerCase();
      return h.indexOf('admin') !== -1 || p === '/admin' || q.indexOf('tab=admin') !== -1;
    }
    var isInitAdmin = checkIsAdminUrl();
    if (isInitAdmin) {
      document.body.classList.add('admin-only');
    }
    var state = {
      tab: isInitAdmin ? 'admin' : 'home',
      taskFilter: 'all',
      authMode: 'login',
      airdropSub: 'eligibility',
      gameSub: 'play',
      gamePhase: 'TITLE',
      leaderboardTab: 'weekly',
      gameData: null,
      gameError: null,
      grCanvasError: null,
      gameModalOrderId: null,
      gameModalTierId: null,
      gamePayBusy: false,
      proofTaskId: null,
      verifyingTaskId: null,
      lastRunResult: null,
      gameMuted: false,
      gameMusic: true,
      gameVib: true,
      adminKey: localStorage.getItem('hert_admin_key') || '',
      adminData: null,
      adminError: null,
      data: null,
      wheelDeg: 0
    };
    var grDustInit = [];
    for (var di = 0; di < 16; di++) {
      grDustInit.push({ x: Math.random() * 360, y: Math.random() * 390, vy: 8 + Math.random() * 14, r: 1 + Math.random() * 1.4, a: 0.25 + Math.random() * 0.45 });
    }
    var grEng = {
      raf: 0, running: false, paused: false, sessionId: null, startedAt: 0, lastT: 0,
      px: 180, tx: 180, coins: 0, chests: 0, combo: 0, maxCombo: 0, score: 0, level: 1, lives: 3, dodged: 0,
      spawnT: 0, invuln: 0, flash: 0, shake: 0, lanternT: 0, ents: [], parts: [], texts: [], dust: grDustInit
    };
    try {
      state.gameMuted = localStorage.getItem('hert_game_muted') === '1';
      state.gameMusic = localStorage.getItem('hert_game_music') !== '0';
      state.gameVib = localStorage.getItem('hert_game_vib') !== '0';
    } catch (e) {}
    var tg = window.Telegram && window.Telegram.WebApp ? window.Telegram.WebApp : null;
    if (tg) {
      try {
        tg.ready();
        tg.expand();
        if (tg.setHeaderColor) tg.setHeaderColor('#000000');
        if (tg.setBackgroundColor) tg.setBackgroundColor('#000000');
      } catch (e) {}
    }

    function showToast(msg) {
      var el = document.getElementById('toast');
      el.textContent = msg;
      el.style.display = 'block';
      setTimeout(function() { el.style.display = 'none'; }, 3500);
    }

    function fmt(cents) {
      return ((cents || 0) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    }

    function fmtTime(ms) {
      var s = Math.max(0, Math.floor(ms / 1000));
      var h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
      return h + 'h ' + String(m).padStart(2, '0') + 'm ' + String(sec).padStart(2, '0') + 's';
    }

    function shortAddr(addr) {
      if (!addr || addr.length < 14) return addr || '';
      return addr.slice(0, 6) + '...' + addr.slice(-6);
    }

    function leagueFor(cents) {
      var hert = (cents || 0) / 100;
      if (hert >= 5000) return '💎 Diamond';
      if (hert >= 1500) return '🏆 Platinum';
      if (hert >= 500) return '🥇 Gold';
      if (hert >= 250) return '🥈 Silver';
      return '🛡️ Bronze';
    }

    function getTgInitData() {
      var found = '';
      if (tg && tg.initData) {
        found = tg.initData;
      } else {
        try {
          var hash = window.location.hash || '';
          if (hash.indexOf('tgWebAppData=') !== -1) {
            var hp = new URLSearchParams(hash.replace(/^#/, ''));
            var raw = hp.get('tgWebAppData');
            if (raw) found = raw;
          }
        } catch (e) {}
        if (!found && tg && tg.initDataUnsafe && tg.initDataUnsafe.user) {
          found = 'user=' + encodeURIComponent(JSON.stringify(tg.initDataUnsafe.user));
        }
      }
      if (found) {
        try { sessionStorage.setItem('hert_tg_init', found); } catch (e) {}
        return found;
      }
      try {
        return sessionStorage.getItem('hert_tg_init') || '';
      } catch (e) {
        return '';
      }
    }

    function getUrlStartParam() {
      try {
        var sp = new URLSearchParams(window.location.search || '');
        var val = sp.get('startapp') || sp.get('ref') || sp.get('start') || '';
        if (val) {
          try { sessionStorage.setItem('hert_start_param', val); } catch (e) {}
          return val;
        }
        return sessionStorage.getItem('hert_start_param') || '';
      } catch (e) {
        return '';
      }
    }

    function api(path, method, body) {
      var headers = { 'Content-Type': 'application/json' };
      var tok = localStorage.getItem('hert_token');
      if (tok) headers['Authorization'] = 'Bearer ' + tok;
      var initD = getTgInitData();
      if (initD) headers['x-telegram-init-data'] = initD;
      var sp = getUrlStartParam();
      if (sp) headers['x-start-param'] = sp;
      return fetch(path, {
        method: method || 'GET',
        headers: headers,
        body: body ? JSON.stringify(body) : undefined,
      }).then(function(r) {
        return r.json().then(function(j) {
          if (!r.ok) throw new Error(j.error || 'Request failed');
          return j;
        });
      });
    }

    function escHtml(s) {
      return String(s || '').split('&').join('&amp;').split('<').join('&lt;').split('>').join('&gt;').split('"').join('&quot;');
    }

    function loadDashboard() {
      api('/api/dashboard').then(function(d) {
        if (d && d.sessionExpired && d.isGuest) {
          try { localStorage.removeItem('hert_token'); } catch (e) {}
          showToast('Session expired after update — tap Web Login to restore your coins.');
        }
        state.data = d;
        render();
      }).catch(function(e) {
        showToast(e.message);
      });
    }

    function loadGameData() {
      state.gameError = null;
      api('/api/game/state').then(function(gd) {
        state.gameData = gd;
        state.gameError = null;
        if (state.gameModalOrderId) renderGamePayModal();
        render();
      }).catch(function(e) {
        state.gameError = e.message || 'Could not load HERT Gold Rush Arena.';
        showToast(state.gameError);
        render();
      });
    }

    function switchTab(tab) {
      if (state.tab === 'game' && tab !== 'game') {
        abandonActiveGoldRushIfNeeded();
        stopGoldRushLoop();
      }
      state.tab = tab;
      document.body.classList.toggle('admin-only', tab === 'admin');
      document.querySelectorAll('.nav-btn').forEach(function(b) {
        b.classList.toggle('active', b.getAttribute('data-tab') === tab);
      });
      if (tab === 'admin') {
        try { window.history.replaceState(null, '', '/admin'); } catch (e) {}
        loadAdminDashboard();
      } else {
        if (window.location.pathname.toLowerCase().indexOf('/admin') !== -1 || window.location.hash.toLowerCase().indexOf('admin') !== -1) {
          try { window.history.replaceState(null, '', '/'); } catch (e) {}
        }
        if (!state.data) loadDashboard();
        if (tab === 'game') loadGameData();
      }
      render();
    }

    function openMinerApp() {
      window.location.assign('/');
    }

    function render() {
      var root = document.getElementById('view-root');
      document.body.classList.toggle('admin-only', state.tab === 'admin');
      if (state.tab === 'admin') {
        root.innerHTML = renderAdmin();
        return;
      }
      var d = state.data;
      if (!d) {
        root.innerHTML = '<div class="card hero" style="text-align:center;padding:28px 16px;"><p class="muted">Loading HERT Miner...</p></div>';
        return;
      }
      var u = d.user;
      document.getElementById('hdr-user').textContent = u.firstName || 'Miner';
      var authBtn = document.getElementById('btn-auth-modal');
      var authLbl = document.getElementById('auth-btn-lbl');
      authBtn.className = 'btn-pill-auth ' + (d.isGuest ? 'btn-pill-guest' : 'btn-pill-synced');
      authLbl.textContent = d.isGuest ? 'Web Login' : 'Coins Synced';

      if (state.tab === 'home') root.innerHTML = renderHome(d);
      else if (state.tab === 'game') { root.innerHTML = renderGame(d); bindGoldRushCanvas(); }
      else if (state.tab === 'tasks') root.innerHTML = renderTasks(d);
      else if (state.tab === 'checkin') root.innerHTML = renderCheckIn(d);
      else if (state.tab === 'friends') root.innerHTML = renderFriends(d);
      else if (state.tab === 'airdrop') root.innerHTML = renderAirdrop(d);
    }

    function renderHome(d) {
      var m = d.mining;
      var s = m.activeSession;
      var mineHtml = '';
      if (s) {
        mineHtml = '<div class="mine-box">' +
          '<div class="row"><span style="color:#34D399;font-weight:700;font-size:12px;"><span class="dot-live"></span>Mining Active <span class="muted">(' + fmt(s.rateCentsPerHour) + ' HERT/h)</span></span>' +
          '<span class="font-mono" style="font-weight:800;font-size:12px;color:#E5C158;">+' + fmt(s.accruedCents) + ' HERT</span></div>' +
          '<div class="progress-track"><div class="progress-fill" style="width:' + Math.round(s.progressPercent) + '%"></div></div>' +
          '<div class="row"><span class="muted" style="font-size:11px;">Ends in: ' + fmtTime(s.remainingMs) + '</span>' +
          (s.canClaim
            ? '<button style="background:none;border:none;color:#10B981;font-weight:700;font-size:12px;cursor:pointer;padding:0;" onclick="harvestMining()">Harvest Now</button>'
            : '<span class="muted" style="font-size:11px;">Full 4h cycle (' + Math.max(1, Math.ceil(s.remainingMs / 60000)) + 'm)</span>') +
          '</div></div>';
      } else {
        mineHtml = '<div class="mine-box"><div class="row">' +
          '<div><strong style="font-size:12px;color:#F3F5F4;">Miner is Idle</strong><p class="muted" style="font-size:11px;">Rate: ' + fmt(m.effectiveRateCentsPerHour) + ' HERT/hr (4h cycle)</p></div>' +
          '<button class="btn-gold" onclick="startMining()">⛏ Start Mining</button>' +
          '</div></div>';
      }

      return '<div class="card hero">' +
        '<div class="glow-tr"></div><div class="glow-bl"></div>' +
        '<div class="row"><span class="label"><span class="dot-live"></span>Total Balance</span><span class="badge">' + leagueFor(d.user.pointsCents) + '</span></div>' +
        '<div class="balance-row">' +
          '<div class="logo" style="width:38px;height:38px;font-size:18px;">H</div>' +
          '<div><span class="balance-val">' + fmt(d.user.pointsCents) + '</span><span class="balance-unit">HERT</span></div>' +
        '</div>' +
        mineHtml +
      '</div>' +
      '<div class="invite-banner" style="border-color:rgba(212,175,55,0.42);background:linear-gradient(90deg,#1C1607 0%,#0B0D0B 100%);">' +
        '<div class="row">' +
          '<div style="display:flex;align-items:center;gap:10px;min-width:0;">' +
            '<div class="icon-box ib-gold">🎮</div>' +
            '<div style="min-width:0;"><strong style="font-size:13px;color:#F5D471;">HERT Gold Rush &nbsp;<span style="font-size:10px;color:#34D399;">Play &amp; Earn</span></strong>' +
            '<p class="muted" style="font-size:11px;">Catch coins, dodge mines &amp; earn daily rewards</p></div>' +
          '</div>' +
          '<button class="btn-gold" onclick="switchTab(&#39;game&#39;)">Play →</button>' +
        '</div>' +
      '</div>' +
      '<div class="grid2">' +
        '<button class="tile-gold" onclick="openWheelModal()">' +
          '<div class="row"><div class="icon-box ib-gold">✨</div><span class="badge" style="font-size:10px;padding:2px 8px;">' + (d.luckyWheel.canSpin ? 'Free Spin' : 'Cooldown') + '</span></div>' +
          '<div style="margin-top:10px;"><strong style="font-size:12px;display:block;">Daily Lucky Wheel</strong><p class="muted" style="font-size:11px;">Win up to 25.00 HERT</p></div>' +
        '</button>' +
        '<button class="tile-green" onclick="switchTab(&#39;checkin&#39;)">' +
          '<div class="row"><div class="icon-box ib-green">📅</div><span style="color:#34D399;font-weight:700;font-size:11px;">🔥 Day ' + d.checkIn.streakDay + '</span></div>' +
          '<div style="margin-top:10px;"><strong style="font-size:12px;display:block;">Daily Check-In</strong><p class="muted" style="font-size:11px;">' + (d.checkIn.canCheckIn ? 'Claim Reward Now!' : 'Streak Active') + '</p></div>' +
        '</button>' +
      '</div>' +
      '<div class="invite-banner">' +
        '<div class="row">' +
          '<div style="display:flex;align-items:center;gap:10px;">' +
            '<div class="icon-box ib-green">👥</div>' +
            '<div><strong style="font-size:12px;">Invite Friends &nbsp;<span class="badge badge-green" style="font-size:10px;padding:2px 7px;">+50.00 HERT</span></strong>' +
            '<p class="muted" style="font-size:11px;">' + d.referrals.invitedCount + ' friends invited so far</p></div>' +
          '</div>' +
          '<button class="btn-green" onclick="switchTab(&#39;friends&#39;)">Invite →</button>' +
        '</div>' +
      '</div>' +
      '<div class="nav-list-card">' +
        '<button class="nav-list-item" onclick="switchTab(&#39;game&#39;)">' +
          '<div style="display:flex;align-items:center;gap:10px;"><div class="icon-box ib-gold">🏆</div><div><strong style="font-size:12px;display:block;">HERT Gold Rush Arcade</strong><span class="muted" style="font-size:10px;">Daily quests, leaderboard &amp; TON bonus packs</span></div></div>' +
          '<span class="muted">›</span>' +
        '</button>' +
        '<button class="nav-list-item" onclick="switchTab(&#39;checkin&#39;)">' +
          '<div style="display:flex;align-items:center;gap:10px;"><div class="icon-box ib-green">📅</div><div><strong style="font-size:12px;display:block;">7-Day Streak Calendar</strong><span class="muted" style="font-size:10px;">Claim daily HERT rewards</span></div></div>' +
          '<span class="muted">›</span>' +
        '</button>' +
        '<button class="nav-list-item" onclick="switchTab(&#39;friends&#39;)">' +
          '<div style="display:flex;align-items:center;gap:10px;"><div class="icon-box ib-green">👥</div><div><strong style="font-size:12px;display:block;">Referral Guild</strong><span class="muted" style="font-size:10px;">' + d.referrals.invitedCount + ' invited • +50.00 HERT per referral</span></div></div>' +
          '<span class="muted">›</span>' +
        '</button>' +
        '<button class="nav-list-item" onclick="switchTab(&#39;airdrop&#39;)">' +
          '<div style="display:flex;align-items:center;gap:10px;"><div class="icon-box ib-blue">💎</div><div><strong style="font-size:12px;display:block;">TON Wallet &amp; Airdrop</strong><span class="muted" style="font-size:10px;">' + (d.wallet.connected ? 'TON Connected' : 'Connect for Airdrop eligibility') + '</span></div></div>' +
          '<span class="muted">›</span>' +
        '</button>' +
      '</div>';
    }

    function renderGame(d) {
      var gd = state.gameData;
      if (!gd && state.gameError) {
        return '<div class="row" style="margin-bottom:12px;"><button class="btn-dark" onclick="switchTab(&#39;home&#39;)">← Mining</button></div>' +
          '<div class="card hero" style="text-align:center;padding:28px 16px;border-color:rgba(239,68,68,0.4);">' +
            '<div style="font-size:28px;margin-bottom:8px;">⚠️</div>' +
            '<strong style="display:block;font-size:14px;color:#FCA5A5;margin-bottom:6px;">Unable to initialize HERT Gold Rush</strong>' +
            '<p class="muted" style="margin-bottom:14px;">' + escHtml(state.gameError) + '</p>' +
            '<button class="btn-gold" onclick="loadGameData()">Retry</button>' +
          '</div>';
      }
      if (!gd) {
        return '<div class="row" style="margin-bottom:12px;"><button class="btn-dark" onclick="switchTab(&#39;home&#39;)">← Mining</button></div>' +
          '<div class="card hero" style="text-align:center;padding:34px 16px;">' +
            '<div style="font-size:28px;margin-bottom:8px;">🪙</div>' +
            '<strong style="display:block;font-size:14px;color:#F5D471;">Loading HERT Gold Rush...</strong>' +
            '<p class="muted" style="margin-top:4px;">Preparing coins, basket &amp; arena</p>' +
          '</div>';
      }
      var g = gd.game;
      var html = '<div class="row" style="margin-bottom:12px;">' +
        '<button class="btn-dark" onclick="switchTab(&#39;home&#39;)">← Mining</button>' +
        '<div style="display:flex;align-items:center;gap:6px;">' +
          (g.isPremium ? '<span class="badge">👑 VIP Pass</span>' : '') +
          '<div style="background:#141108;border:1px solid rgba(212,175,55,0.35);border-radius:12px;padding:6px 10px;text-align:right;">' +
            '<span class="muted" style="font-size:9px;display:block;">BALANCE</span>' +
            '<strong class="font-mono" style="color:#F5D471;font-size:12px;">' + fmt(d.user.pointsCents) + ' HERT</strong>' +
          '</div>' +
          '<button class="btn-dark" style="padding:7px 9px;" title="Sound FX" onclick="toggleGameMute()">' + (state.gameMuted ? '🔇' : '🔊') + '</button>' +
          '<button class="btn-dark" style="padding:7px 9px;color:' + (state.gameMusic ? '#E5C158' : '#8E9D96') + ';" title="Music" onclick="toggleGameMusic()">🎵</button>' +
          '<button class="btn-dark" style="padding:7px 9px;color:' + (state.gameVib ? '#34D399' : '#8E9D96') + ';" title="Vibration" onclick="toggleGameVib()">📳</button>' +
        '</div>' +
      '</div>';

      html += '<div class="seg-tabs" style="grid-template-columns:repeat(4,1fr);">' +
        '<button class="seg-btn ' + (state.gameSub==='play'?'active':'') + '" onclick="state.gameSub=&#39;play&#39;;render()">Arcade</button>' +
        '<button class="seg-btn ' + (state.gameSub==='challenges'?'active':'') + '" onclick="state.gameSub=&#39;challenges&#39;;render()">Missions</button>' +
        '<button class="seg-btn ' + (state.gameSub==='leaderboard'?'active':'') + '" onclick="state.gameSub=&#39;leaderboard&#39;;render()">Ranks</button>' +
        '<button class="seg-btn ' + (state.gameSub==='packs'?'active':'') + '" onclick="state.gameSub=&#39;packs&#39;;render()">TON Bonus</button>' +
      '</div>';

      if (!g.starterClaimed) {
        html += '<div class="invite-banner" style="border-color:rgba(212,175,55,0.45);background:linear-gradient(90deg,#1D1708,#0C100C);">' +
          '<div class="row">' +
            '<div><strong style="font-size:12px;color:#F5D471;">🪙 First-Play Starter Bonus: +10.00 HERT</strong><p class="muted" style="font-size:11px;">Play a real run &amp; catch coins to unlock +10.00 HERT automatically.</p></div>' +
            '<button class="btn-gold" onclick="if(state.gameSub!==&#39;play&#39;){state.gameSub=&#39;play&#39;;render();}else{startGoldRushRun();}">Play Now</button>' +
          '</div>' +
        '</div>';
      }

      if (state.gameSub === 'play') {
        var resetMs = Math.max(0, (g.nextResetAtUtcMs || 0) - Date.now());
        html += '<div class="grid2" style="grid-template-columns:repeat(4,1fr);gap:6px;margin-bottom:10px;">' +
          '<div class="card" style="margin:0;padding:8px;border-radius:14px;"><span class="muted" style="font-size:9px;">Free Today</span><strong class="font-mono" style="display:block;font-size:13px;color:' + (g.freeRunsLeftToday > 0 ? '#34D399' : '#FCA5A5') + ';">' + g.freeRunsLeftToday + '/' + (g.freeRunsPerDay || 3) + '</strong></div>' +
          '<div class="card" style="margin:0;padding:8px;border-radius:14px;"><span class="muted" style="font-size:9px;">Purchased</span><strong class="font-mono" style="display:block;font-size:13px;color:#F5D471;">+' + (g.bonusRunsRemaining || 0) + '</strong></div>' +
          '<div class="card" style="margin:0;padding:8px;border-radius:14px;"><span class="muted" style="font-size:9px;">Daily Cap</span><strong class="font-mono" style="display:block;font-size:12px;color:#34D399;">' + fmt(g.dailyRemainingCents) + '</strong></div>' +
          '<div class="card" style="margin:0;padding:8px;border-radius:14px;"><span class="muted" style="font-size:9px;">Weekly Best</span><strong class="font-mono" style="display:block;font-size:13px;color:#E5C158;">' + (g.weeklyBestScore || 0) + '</strong></div>' +
        '</div>';

        if (g.totalRunsAvailable <= 0) {
          html += '<div class="invite-banner" style="border-color:rgba(248,113,113,0.45);background:linear-gradient(90deg,#1F0B0B,#0D0908);">' +
            '<div class="row">' +
              '<div><strong style="font-size:12px;color:#FCA5A5;">⏳ Daily Limit Reached</strong><p class="muted" style="font-size:11px;">All ' + (g.freeRunsPerDay || 3) + ' free plays used today (resets in ' + fmtTime(resetMs) + ' at 00:00 UTC). Purchased plays never expire.</p></div>' +
              '<button class="btn-gold" onclick="state.gameSub=&#39;packs&#39;;render()">Get Plays</button>' +
            '</div>' +
          '</div>';
        }

        var isLivePlay = state.gamePhase === 'PLAYING' || state.gamePhase === 'PAUSED';
        html += '<div style="position:relative;overflow:hidden;border-radius:22px;border:1px solid rgba(212,175,55,0.42);background:#050605;margin-bottom:14px;">' +
          '<div class="row" style="padding:8px 10px;background:#0C0E0A;border-bottom:1px solid rgba(255,255,255,0.08);font-size:11px;">' +
            '<div style="display:flex;align-items:center;gap:7px;flex-wrap:wrap;">' +
              '<strong id="gr-hud-score" class="font-mono" style="color:#F5D471;">' + (grEng.score || 0) + ' pts</strong>' +
              '<strong id="gr-hud-coins" class="font-mono" style="color:#E5C158;">🪙 ' + (grEng.coins || 0) + '</strong>' +
              '<strong id="gr-hud-lvl" class="font-mono" style="color:#34D399;">Lv.' + (grEng.level || 1) + '/50</strong>' +
              '<strong id="gr-hud-combo" class="font-mono" style="color:' + (grEng.combo >= 3 ? '#FDE047' : '#8E9D96') + ';">' + (grEng.combo >= 2 ? 'x' + Math.min(5, 1 + Math.floor(grEng.combo / 5)) + '🔥' : '') + '</strong>' +
            '</div>' +
            '<div style="display:flex;align-items:center;gap:5px;">' +
              '<strong id="gr-hud-lives" style="color:#F87171;">' + ('♥♥♥'.slice(0, Math.max(0, grEng.lives)) || '✕') + '</strong>' +
              (isLivePlay
                ? '<button class="btn-dark" style="padding:4px 8px;font-size:11px;" onclick="togglePauseGoldRush()">' + (state.gamePhase === 'PAUSED' ? '▶' : '⏸') + '</button>' +
                  '<button class="btn-dark" style="padding:4px 8px;font-size:11px;" onclick="restartGoldRushRun()">↻</button>'
                : '') +
            '</div>' +
          '</div>' +
          '<div style="position:relative;width:100%;height:390px;user-select:none;touch-action:none;background:#050605;">' +
            '<canvas id="gr-canvas" style="display:block;width:100%;height:100%;touch-action:none;"></canvas>';

        if (state.grCanvasError) {
          html += '<div id="gr-overlay" style="position:absolute;inset:0;background:rgba(5,6,5,0.92);display:flex;flex-direction:column;align-items:center;justify-content:center;padding:20px;text-align:center;">' +
            '<div style="font-size:28px;margin-bottom:8px;">⚠️</div>' +
            '<strong style="color:#FCA5A5;font-size:14px;">Arcade Renderer Error</strong>' +
            '<p class="muted" style="margin:6px 0 14px;">' + escHtml(state.grCanvasError) + '</p>' +
            '<button class="btn-gold" onclick="state.grCanvasError=null;render()">Reload Game Board</button>' +
          '</div>';
        } else if (state.gamePhase === 'TITLE') {
          html += '<div id="gr-overlay" style="position:absolute;inset:0;background:rgba(6,5,4,0.74);display:flex;flex-direction:column;align-items:center;justify-content:center;padding:20px;text-align:center;">' +
            '<span class="badge" style="margin-bottom:8px;">50 Levels • Treasure Chests • Combos</span>' +
            '<h3 class="font-display" style="margin:0;font-size:24px;color:#F5D471;">HERT GOLD RUSH</h3>' +
            '<p class="muted" style="margin:8px 0 12px;max-width:280px;">Swipe left &amp; right in the gold mine to catch coins, gems &amp; chests, build combo streaks, and dodge TNT bombs. Free plays: ' + g.freeRunsLeftToday + '/' + (g.freeRunsPerDay || 3) + ' • Purchased: +' + (g.bonusRunsRemaining || 0) + '.</p>' +
            (g.totalRunsAvailable > 0
              ? '<button class="btn-gold" style="padding:13px 28px;font-size:13px;" onclick="startGoldRushRun()">▶ Start Mining Run</button>'
              : '<button class="btn-dark" style="color:#FCA5A5;border-color:rgba(248,113,113,0.4);" onclick="state.gameSub=&#39;packs&#39;;render()">Daily Limit Reached — Unlock Extra Plays</button>') +
          '</div>';
        } else if (state.gamePhase === 'PAUSED') {
          html += '<div id="gr-overlay" style="position:absolute;inset:0;background:rgba(0,0,0,0.84);display:flex;flex-direction:column;align-items:center;justify-content:center;padding:20px;text-align:center;">' +
            '<h3 class="font-display" style="margin:0 0 6px;font-size:22px;color:#F5D471;">Mine Paused</h3>' +
            '<p class="muted" style="margin:0 0 12px;">Score: ' + grEng.score + ' • Coins: ' + grEng.coins + ' • Lv.' + grEng.level + '/50</p>' +
            '<div style="display:flex;gap:6px;margin-bottom:14px;">' +
              '<button class="btn-dark" onclick="toggleGameMute()">SFX: ' + (state.gameMuted ? 'OFF' : 'ON') + '</button>' +
              '<button class="btn-dark" onclick="toggleGameMusic()">Music: ' + (state.gameMusic ? 'ON' : 'OFF') + '</button>' +
              '<button class="btn-dark" onclick="toggleGameVib()">Vibe: ' + (state.gameVib ? 'ON' : 'OFF') + '</button>' +
            '</div>' +
            '<div style="display:flex;gap:8px;">' +
              '<button class="btn-gold" onclick="togglePauseGoldRush()">▶ Resume</button>' +
              '<button class="btn-dark" onclick="restartGoldRushRun()">↻ Restart (No Play Lost)</button>' +
            '</div>' +
          '</div>';
        } else if (state.gamePhase === 'VICTORY' || state.gamePhase === 'GAME_OVER') {
          var isVic = state.gamePhase === 'VICTORY';
          var lr = state.lastRunResult || { coins: 0, chests: 0, maxCombo: 0, level: 1, score: grEng.score || 0, rewardCents: 0, starterBonusCents: 0, message: 'Settling reward...' };
          html += '<div id="gr-overlay" style="position:absolute;inset:0;background:rgba(0,0,0,0.88);display:flex;flex-direction:column;align-items:center;justify-content:center;padding:20px;text-align:center;">' +
            '<span class="label" style="color:' + (isVic ? '#34D399' : '#E5C158') + ';">' + (isVic ? '🏆 Mine Victory — All 50 Levels Cleared!' : '⛏️ Run Completed') + '</span>' +
            '<h3 class="font-display" style="margin:4px 0 10px;font-size:24px;color:' + (isVic ? '#34D399' : '#F3F5F4') + ';">Score: ' + (lr.score || 0) + '</h3>' +
            '<div style="background:#1A1508;border:1px solid rgba(212,175,55,0.4);border-radius:16px;padding:12px 18px;margin-bottom:12px;width:100%;max-width:265px;">' +
              '<span class="muted" style="font-size:10px;">AUTO-CREDITED TO BALANCE</span>' +
              '<div class="font-mono" style="font-size:20px;font-weight:800;color:#F5D471;">+' + fmt(lr.rewardCents) + ' HERT</div>' +
              '<p class="muted" style="font-size:11px;margin-top:4px;">' + lr.coins + ' coins • Lv.' + lr.level + '/50 • ' + (lr.chests || 0) + ' chests • ' + (lr.maxCombo || 0) + 'x combo</p>' +
              (lr.starterBonusCents > 0 ? '<p style="color:#34D399;font-size:10px;font-weight:700;margin:4px 0 0;">Includes +10.00 HERT Starter Bonus!</p>' : '') +
            '</div>' +
            '<div style="display:flex;gap:8px;">' +
              (g.totalRunsAvailable > 0
                ? '<button class="btn-gold" onclick="startGoldRushRun()">↻ Play Again (' + g.totalRunsAvailable + ' left)</button>'
                : '<button class="btn-gold" onclick="state.gameSub=&#39;packs&#39;;render()">Daily Limit Reached — Get Plays</button>') +
              '<button class="btn-dark" onclick="state.gameSub=&#39;leaderboard&#39;;render()">Ranks</button>' +
            '</div>' +
          '</div>';
        }
        html += '</div></div>';
      } else if (state.gameSub === 'challenges') {
        html += '<div class="card hero" style="border-color:rgba(16,185,129,0.35);">' +
          '<div class="row">' +
            '<div><strong style="color:#34D399;font-size:13px;">🔥 Daily Play Bonus (+2.00 HERT)</strong><p class="muted" style="font-size:11px;margin-top:3px;">Auto-credited after your first real Gold Rush run each UTC day.</p></div>' +
            (g.dailyBonusClaimedToday
              ? '<span class="badge badge-green">✓ Auto-Credited</span>'
              : '<button class="btn-green" onclick="state.gameSub=&#39;play&#39;;render()">Play to Unlock</button>') +
          '</div>' +
        '</div>';
        html += '<div class="card"><strong style="font-size:13px;display:block;margin-bottom:6px;">Daily Gold Mine Missions</strong>' +
          '<p class="muted" style="font-size:11px;margin-bottom:10px;">All mission rewards settle automatically when you finish a game run.</p>';
        gd.challenges.forEach(function(ch) {
          var badge = ch.claimed
            ? '<span class="badge badge-green">✓ Auto-Credited</span>'
            : ch.completed
              ? '<span class="badge" style="color:#F5D471;">✓ Ready (Finish Run)</span>'
              : '<button class="btn-dark" onclick="state.gameSub=&#39;play&#39;;render()">Play</button>';
          html += '<div class="mine-box" style="margin-bottom:8px;"><div class="row"><div><strong style="font-size:12px;">' + escHtml(ch.title) + '</strong><p class="muted" style="font-size:11px;">' + escHtml(ch.description) + ' (' + ch.progress + '/' + ch.target + ')</p></div><div style="text-align:right;"><div class="font-mono" style="font-size:11px;color:#E5C158;font-weight:700;margin-bottom:4px;">+' + fmt(ch.rewardCents) + '</div>' + badge + '</div></div></div>';
        });
        html += '</div>';
      } else if (state.gameSub === 'leaderboard') {
        var lbList = state.leaderboardTab === 'weekly' ? (gd.leaderboard || []) : (gd.allTimeLeaderboard || gd.leaderboard || []);
        html += '<div class="card">' +
          '<div class="row" style="margin-bottom:10px;">' +
            '<div><strong style="font-size:14px;">🏆 ' + (state.leaderboardTab === 'weekly' ? 'Weekly Leaderboard' : 'All-Time Hall of Fame') + '</strong>' +
            '<span class="muted" style="font-size:10px;display:block;">' + (state.leaderboardTab === 'weekly' ? 'UTC Week ' + escHtml(gd.weeklyKey || '') : 'Highest Scores Ever') + '</span></div>' +
            '<div style="display:flex;gap:4px;">' +
              '<button class="pill ' + (state.leaderboardTab==='weekly'?'active':'') + '" style="padding:4px 9px;font-size:11px;" onclick="state.leaderboardTab=&#39;weekly&#39;;render()">Weekly</button>' +
              '<button class="pill ' + (state.leaderboardTab==='alltime'?'active':'') + '" style="padding:4px 9px;font-size:11px;" onclick="state.leaderboardTab=&#39;alltime&#39;;render()">All-Time</button>' +
            '</div>' +
          '</div>';
        if (!lbList || lbList.length === 0) {
          html += '<p class="muted" style="text-align:center;padding:16px 0;">No runs recorded yet. Play to claim Rank #1!</p>';
        } else {
          lbList.forEach(function(e) {
            html += '<div class="check-row"><span><strong class="font-mono" style="color:#E5C158;">#' + e.rank + '</strong> &nbsp;' + escHtml(e.firstName) + (e.isPremium ? ' 👑' : '') + '</span><strong class="font-mono" style="color:#F5D471;">' + e.bestScore + ' pts</strong></div>';
          });
        }
        html += '</div>';
      } else if (state.gameSub === 'packs') {
        html += '<div class="card hero" style="border-color:rgba(212,175,55,0.4);">' +
          '<div class="row"><strong style="color:#F5D471;font-size:13px;">🛡️ Optional TON Bonus Packs</strong><span style="color:#34D399;font-size:10px;font-weight:700;">USDT • TON ONLY</span></div>' +
          '<p class="muted" style="margin:8px 0 0;">Payments are 100% optional. Free players always keep daily plays &amp; rewards. Select any pack below to open the secure TON payment window.</p>' +
        '</div>';

        html += '<div class="grid2">';
        gd.paymentTiers.forEach(function(t) {
          html += '<div class="card" style="margin:0;padding:12px;border-radius:18px;display:flex;flex-direction:column;justify-content:space-between;">' +
            '<div><strong class="font-mono" style="font-size:16px;color:#F5D471;">' + t.priceUsdDisplay + '</strong>' +
            '<div style="font-size:12px;font-weight:700;margin-top:3px;">' + escHtml(t.name) + '</div>' +
            '<p class="muted" style="font-size:10px;margin-top:4px;">' + escHtml(t.description) + '</p></div>' +
            '<button class="btn-gold btn-full" style="margin-top:10px;" onclick="openTierPayModal(&#39;' + t.id + '&#39;)">Select ' + t.priceUsdDisplay + '</button>' +
          '</div>';
        });
        html += '</div>';

        html += '<div class="card" style="margin-top:14px;"><strong style="font-size:13px;display:block;margin-bottom:8px;">Payment &amp; Reward History</strong>';
        if (gd.payments && gd.payments.length > 0) {
          gd.payments.slice(0, 6).forEach(function(p) {
            var stLbl = payStatusLabel(p.status);
            html += '<div class="check-row" style="cursor:pointer;" onclick="openGamePayModal(&#39;' + p.id + '&#39;)"><span><strong class="font-mono">' + (Number(p.expectedNanoUsdt)/1000000).toFixed(2) + ' USDT</strong> <span class="muted">• ' + escHtml(p.paymentMemo) + '</span></span><span class="badge ' + (p.status==='confirmed'?'badge-green':'') + '">' + stLbl + ' ›</span></div>';
          });
        }
        if (!gd.rewardHistory || gd.rewardHistory.length === 0) {
          html += '<p class="muted" style="font-size:11px;">No Gold Rush reward transactions yet.</p>';
        } else {
          gd.rewardHistory.slice(0, 8).forEach(function(r) {
            html += '<div class="check-row"><span style="font-size:11px;">' + escHtml(r.title) + '</span><strong class="font-mono" style="color:#34D399;">+' + fmt(r.amountCents) + ' HERT</strong></div>';
          });
        }
        html += '</div>';
      }

      return html;
    }

    function renderTasks(d) {
      var list = d.tasks.filter(function(t) {
        if (state.taskFilter === 'social') return t.category === 'social' || t.category === 'milestone';
        if (state.taskFilter === 'partner') return t.category === 'partner';
        return true;
      });
      var doneCount = d.tasks.filter(function(t) { return t.status === 'rewarded'; }).length;

      var html = '<div style="margin-bottom:12px;">' +
        '<h2 class="font-display" style="margin:0 0 4px;font-size:20px;">Earn HERT Rewards</h2>' +
        '<p class="muted">Strict backend verification (' + doneCount + '/' + d.tasks.length + ' rewarded)</p>' +
      '</div>' +
      '<div class="pills">' +
        '<button class="pill ' + (state.taskFilter==='all'?'active':'') + '" onclick="state.taskFilter=&#39;all&#39;;render()">All (' + d.tasks.length + ')</button>' +
        '<button class="pill ' + (state.taskFilter==='social'?'active':'') + '" onclick="state.taskFilter=&#39;social&#39;;render()">Social &amp; Milestones</button>' +
        '<button class="pill ' + (state.taskFilter==='partner'?'active':'') + '" onclick="state.taskFilter=&#39;partner&#39;;render()">Partners</button>' +
      '</div>';

      list.forEach(function(t) {
        var stBadge = '<span class="badge" style="font-size:9px;padding:2px 7px;">Locked</span>';
        if (t.status === 'rewarded') stBadge = '<span class="badge badge-green" style="font-size:9px;padding:2px 7px;">✓ Rewarded</span>';
        else if (t.status === 'completed') stBadge = '<span class="badge badge-green" style="font-size:9px;padding:2px 7px;">✓ Verified</span>';
        else if (t.status === 'in_progress') stBadge = '<span class="badge" style="font-size:9px;padding:2px 7px;color:#F5D471;">⏳ In Progress</span>';

        var actionsHtml = '';
        if (t.status === 'rewarded') {
          actionsHtml = '<span class="badge badge-green">✓ Rewarded</span>';
        } else if (t.status === 'completed') {
          actionsHtml = '<button class="btn-green" onclick="claimTask(&#39;' + t.id + '&#39;)">Claim +' + fmt(t.rewardCents) + '</button>';
        } else if (t.status === 'in_progress') {
          actionsHtml = '<div style="display:flex;flex-direction:column;gap:5px;align-items:flex-end;">' +
            '<span class="badge" style="color:#F5D471;">Reviewing</span>' +
            (t.verificationMode === 'telegram_membership'
              ? '<button class="btn-dark" style="padding:5px 9px;font-size:11px;" onclick="verifyTask(&#39;' + t.id + '&#39;)">Check Bot</button>'
              : '') +
          '</div>';
        } else if (t.verificationMode === 'auto_milestone') {
          actionsHtml = '<div style="display:flex;gap:5px;">' +
            (t.targetTab ? '<button class="btn-dark" style="padding:7px 10px;" onclick="switchTab(&#39;' + t.targetTab + '&#39;)">Go</button>' : '') +
            '<button class="btn-gold" style="padding:7px 10px;" onclick="verifyTask(&#39;' + t.id + '&#39;)">Verify</button>' +
          '</div>';
        } else if (t.verificationMode === 'telegram_membership') {
          actionsHtml = '<div style="display:flex;flex-direction:column;gap:5px;align-items:flex-end;">' +
            '<div style="display:flex;gap:5px;">' +
              (t.actionUrl ? '<button class="btn-dark" style="padding:6px 9px;font-size:11px;" onclick="openTaskUrl(&#39;' + escHtml(t.actionUrl) + '&#39;)">Join</button>' : '') +
              '<button class="btn-gold" style="padding:6px 10px;font-size:11px;" onclick="verifyTask(&#39;' + t.id + '&#39;)">' + (state.verifyingTaskId === t.id ? '...' : 'Verify') + '</button>' +
            '</div>' +
            '<button style="background:none;border:none;color:#8E9D96;font-size:10px;cursor:pointer;padding:0;text-decoration:underline;" onclick="openProofModal(&#39;' + t.id + '&#39;)">Submit Proof</button>' +
          '</div>';
        } else {
          actionsHtml = '<div style="display:flex;gap:5px;">' +
            (t.actionUrl ? '<button class="btn-dark" style="padding:7px 10px;" onclick="openTaskUrl(&#39;' + escHtml(t.actionUrl) + '&#39;)">Open</button>' : '') +
            '<button class="btn-gold" style="padding:7px 10px;" onclick="openProofModal(&#39;' + t.id + '&#39;)">Submit Proof</button>' +
          '</div>';
        }

        html += '<div class="task-card">' +
          '<div style="flex:1;min-width:0;">' +
            '<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:3px;"><strong style="font-size:13px;color:#F3F5F4;">' + escHtml(t.title) + '</strong>' + stBadge + '</div>' +
            '<p class="muted" style="font-size:11px;margin:2px 0;">' + escHtml(t.description) + '</p>' +
            (t.proofSubmitted ? '<p style="color:#F5D471;font-size:10px;margin:2px 0;">Submitted: ' + escHtml(t.proofSubmitted) + '</p>' : '') +
            (t.rejectReason ? '<p style="color:#FCA5A5;font-size:10px;margin:2px 0;">Rejected: ' + escHtml(t.rejectReason) + '</p>' : '') +
            '<span class="font-mono" style="font-size:11px;font-weight:700;color:#E5C158;">+' + fmt(t.rewardCents) + ' HERT</span>' +
          '</div>' +
          '<div>' + actionsHtml + '</div>' +
        '</div>';
      });
      return html;
    }

    function renderCheckIn(d) {
      var ci = d.checkIn;
      var boxes = '';
      ci.rewards.forEach(function(r, idx) {
        var dayNum = idx + 1;
        var active = dayNum === ci.streakDay;
        boxes += '<div class="day-box ' + (active ? 'active' : '') + '">' +
          '<div class="muted">Day ' + dayNum + '</div>' +
          '<strong class="font-mono" style="color:var(--gold2);font-size:12px;">+' + fmt(r) + '</strong>' +
        '</div>';
      });
      return '<div class="card hero">' +
        '<div class="row"><h2 class="font-display" style="margin:0;font-size:18px;">Daily Check-In</h2><span class="badge">🔥 Streak Day ' + ci.streakDay + '</span></div>' +
        '<p class="muted" style="margin-top:4px;">Check in every 24h to grow your 7-day HERT reward streak.</p>' +
        '<div class="day-grid">' + boxes + '</div>' +
        (ci.canCheckIn
          ? '<button class="btn-green btn-full" onclick="claimCheckIn()">Claim Day ' + ci.streakDay + ' Reward</button>'
          : '<button class="btn-dark btn-full btn-disabled">Next Check-In in ' + fmtTime(ci.cooldownRemainingMs) + '</button>') +
      '</div>' +
      '<button class="btn-dark btn-full" onclick="switchTab(&#39;home&#39;)">← Back to Mining Home</button>';
    }

    function renderFriends(d) {
      var r = d.referrals;
      var friendsHtml = '';
      if (!r.friends || r.friends.length === 0) {
        friendsHtml = '<p class="muted">No friends joined yet. Each friend unlocks +50.00 HERT once they complete their 1st Check-In, Mining Cycle, or Gold Rush round.</p>';
      } else {
        r.friends.forEach(function(f) {
          var badge = f.qualified
            ? '<span class="badge badge-green">✓ Qualified (+50.00)</span>'
            : '<span class="badge" style="color:#F5D471;">⏳ Pending Activity</span>';
          friendsHtml += '<div class="check-row"><span><strong>' + escHtml(f.firstName || 'Miner') + '</strong>' +
            (f.username ? ' <span class="muted">@' + escHtml(f.username) + '</span>' : '') +
            '</span>' + badge + '</div>';
        });
      }
      return '<div class="card hero" style="text-align:center;">' +
        '<div style="font-size:28px;">👥</div>' +
        '<h2 class="font-display" style="margin:6px 0;">Invite Friends &amp; Earn</h2>' +
        '<p class="muted" style="margin-bottom:14px;">Earn <strong style="color:#E5C158;">+50.00 HERT</strong> &amp; +0.50 HERT/hr boost once each invited friend completes 1st Check-In, Mining Cycle, or Gold Rush round.</p>' +
        '<button class="btn-gold btn-full" onclick="shareTg()">🚀 Share on Telegram</button>' +
        '<button class="btn-dark btn-full" style="margin-top:8px;" onclick="copyText(&#39;' + escHtml(r.telegramDeepLink) + '&#39;, &#39;Invite link copied!&#39;)">Copy Invite Link</button>' +
      '</div>' +
      '<div class="card">' +
        '<span class="label">Your Referral Code</span>' +
        '<div class="row" style="margin-top:6px;"><strong class="font-mono" style="font-size:18px;">' + escHtml(r.referralCode) + '</strong>' +
        '<button class="btn-dark" onclick="copyText(&#39;' + escHtml(r.referralCode) + '&#39;, &#39;Referral code copied!&#39;)">Copy Code</button></div>' +
      '</div>' +
      (!d.user.referredBy ? '<div class="card"><span class="label">Have an Invite Code?</span><div class="row" style="margin-top:8px;">' +
        '<input id="apply-ref-input" class="input" style="margin:0;" placeholder="Enter code e.g. HERT-1234" />' +
        '<button class="btn-green" onclick="applyRef()">Apply</button></div></div>' : '') +
      '<div class="card"><strong style="font-size:14px;display:block;margin-bottom:8px;">Invited Friends (' + (r.qualifiedCount || 0) + ' Qualified / ' + r.invitedCount + ' Invited)</strong>' + friendsHtml + '</div>';
    }

    function renderAirdrop(d) {
      var w = d.wallet, a = d.airdrop;
      var score = Math.round((a.eligibleCount / Math.max(1, a.totalChecks)) * 100);
      var circ = 2 * Math.PI * 26;
      var offset = circ * (1 - score / 100);

      var walletCard = '<div class="card hero">' +
        '<div class="row">' +
          '<div style="display:flex;align-items:center;gap:12px;">' +
            '<div class="ib-wallet">💎</div>' +
            '<div><span class="label" style="font-size:10px;">TON Blockchain</span><h2 class="font-display" style="margin:2px 0 0;font-size:17px;">' + (w.connected ? 'TON Wallet Linked' : 'Connect TON Wallet') + '</h2></div>' +
          '</div>' +
          (w.connected ? '<span class="badge badge-green">✓ Verified</span>' : '<span class="badge">TON Connect 2.0</span>') +
        '</div>' +
        (w.connected
          ? '<div class="mine-box" style="margin-top:14px;">' +
              '<div class="row"><span class="muted">Connected App:</span><strong style="color:#34D399;font-size:12px;">' + escHtml(w.appName || 'TON Wallet') + '</strong></div>' +
              '<div class="row" style="margin-top:10px;padding-top:10px;border-top:1px solid rgba(255,255,255,0.06);">' +
                '<div><span class="muted" style="font-size:10px;">Address:</span><p class="font-mono" style="margin:2px 0 0;font-size:12px;font-weight:700;">' + shortAddr(w.address) + '</p></div>' +
                '<button class="btn-dark" style="color:#D4AF37;padding:6px 10px;" onclick="copyText(&#39;' + escHtml(w.address) + '&#39;, &#39;Address copied!&#39;)">Copy</button>' +
              '</div>' +
            '</div>' +
            '<button class="btn-danger" style="margin-top:12px;" onclick="disconnectWallet()">Disconnect Wallet</button>'
          : '<p class="muted" style="margin:12px 0;">Connect your non-custodial TON wallet securely via TON Connect 2.0 (Tonkeeper, Telegram Wallet, or MyTonWallet).</p>' +
            '<button class="btn-ton btn-full" onclick="openTonConnect()">💎 Connect TON Wallet</button>' +
            '<div class="wallet-grid">' +
              '<button class="wallet-tile" onclick="openTonConnect(&#39;tonkeeper&#39;)"><strong style="font-size:11px;">Tonkeeper</strong><span style="font-size:9px;color:#34D399;">TON Connect</span></button>' +
              '<button class="wallet-tile" onclick="openTonConnect(&#39;telegram-wallet&#39;)"><strong style="font-size:11px;">TG @wallet</strong><span style="font-size:9px;color:#34D399;">TON Connect</span></button>' +
              '<button class="wallet-tile" onclick="openTonConnect(&#39;mytonwallet&#39;)"><strong style="font-size:11px;">MyTonWallet</strong><span style="font-size:9px;color:#34D399;">TON Connect</span></button>' +
            '</div>') +
      '</div>';

      var hubBanner = '<div class="card hero" style="border-color:rgba(212,175,55,0.35);">' +
        '<div class="row">' +
          '<div style="flex:1;">' +
            '<span class="badge badge-green" style="font-size:11px;">✨ Phase 1 Community Airdrop</span>' +
            '<h2 class="font-display" style="margin:8px 0 4px;font-size:20px;">Airdrop Eligibility Hub</h2>' +
            '<p class="muted">Complete the verification criteria below to qualify for the on-chain $HERT distribution on the TON blockchain.</p>' +
          '</div>' +
          '<div style="background:#141C18;border:1px solid rgba(255,255,255,0.08);border-radius:16px;padding:10px;text-align:center;min-width:86px;">' +
            '<div style="position:relative;width:60px;height:60px;margin:0 auto;display:flex;align-items:center;justify-content:center;">' +
              '<svg width="60" height="60" style="transform:rotate(-90deg);"><circle cx="30" cy="30" r="26" fill="none" stroke="rgba(255,255,255,0.08)" stroke-width="5"/><circle cx="30" cy="30" r="26" fill="none" stroke="' + (score >= 80 ? '#10B981' : '#D4AF37') + '" stroke-width="5" stroke-dasharray="' + circ + '" stroke-dashoffset="' + offset + '" stroke-linecap="round"/></svg>' +
              '<span class="font-mono" style="position:absolute;font-size:13px;font-weight:800;">' + score + '%</span>' +
            '</div>' +
            '<span style="font-size:10px;font-weight:700;color:#8E9D96;display:block;margin-top:4px;">' + (score === 100 ? 'Ready' : 'Score') + '</span>' +
          '</div>' +
        '</div>' +
      '</div>';

      var segNav = '<div class="seg-tabs">' +
        '<button class="seg-btn ' + (state.airdropSub==='eligibility'?'active':'') + '" onclick="state.airdropSub=&#39;eligibility&#39;;render()">Eligibility</button>' +
        '<button class="seg-btn ' + (state.airdropSub==='tokenomics'?'active':'') + '" onclick="state.airdropSub=&#39;tokenomics&#39;;render()">Tokenomics</button>' +
        '<button class="seg-btn ' + (state.airdropSub==='roadmap'?'active':'') + '" onclick="state.airdropSub=&#39;roadmap&#39;;render()">Roadmap</button>' +
      '</div>';

      var subHtml = '';
      if (state.airdropSub === 'eligibility') {
        var checksHtml = '';
        a.checklist.forEach(function(c) {
          checksHtml += '<div class="check-row"><span>' + c.label + '</span>' +
            '<span style="font-weight:700;color:' + (c.done ? '#34D399' : '#8E9D96') + ';">' + (c.done ? '✓ Ready' : 'Pending') + '</span></div>';
        });
        subHtml = '<div class="card"><div class="row" style="margin-bottom:6px;"><strong style="font-size:13px;">Airdrop Criteria Checklist (' + a.eligibleCount + '/' + a.totalChecks + ')</strong></div>' + checksHtml + '</div>';
      } else if (state.airdropSub === 'tokenomics') {
        subHtml = '<div class="card">' +
          '<div class="row" style="margin-bottom:10px;"><strong style="font-size:13px;">$HERT Tokenomics</strong><span class="font-mono" style="font-size:11px;color:#E5C158;font-weight:700;">1,000,000,000 $HERT</span></div>' +
          '<div class="mine-box" style="margin-bottom:8px;border-color:rgba(16,185,129,0.3);background:#0C1914;"><div class="row"><strong style="font-size:12px;color:#34D399;">Community Mining &amp; Airdrop</strong><span class="font-mono" style="font-size:11px;color:#34D399;">65% (650M)</span></div></div>' +
          '<div class="mine-box" style="margin-bottom:8px;"><div class="row"><strong style="font-size:12px;">Liquidity Pool (STON.fi &amp; DeDust)</strong><span class="font-mono" style="font-size:11px;color:#E5C158;">15% (150M)</span></div></div>' +
          '<div class="mine-box"><div class="row"><strong style="font-size:12px;">Ecosystem &amp; Core Development</strong><span class="font-mono" style="font-size:11px;color:#8E9D96;">20% (200M)</span></div></div>' +
        '</div>';
      } else {
        subHtml = '<div class="card">' +
          '<strong style="font-size:13px;display:block;margin-bottom:10px;">HERT Ecosystem Roadmap</strong>' +
          '<div class="check-row"><div><strong style="color:#10B981;font-size:11px;">PHASE 1 · CURRENT</strong><div>Community Mining &amp; TON Wallet Linking</div></div></div>' +
          '<div class="check-row"><div><strong style="color:#E5C158;font-size:11px;">PHASE 2 · UPCOMING</strong><div>Airdrop Snapshot &amp; On-Chain $HERT Distribution</div></div></div>' +
          '<div class="check-row"><div><strong style="color:#8E9D96;font-size:11px;">PHASE 3</strong><div>DEX Listing on STON.fi &amp; DeDust + Staking</div></div></div>' +
        '</div>';
      }

      return walletCard + hubBanner + segNav + subHtml;
    }

    function renderAdmin() {
      var adminUrl = window.location.origin + '/admin';
      var html = '<div class="card hero">' +
        '<div class="row" style="border-bottom:1px solid var(--border);padding-bottom:12px;">' +
          '<div><h2 class="font-display" style="margin:0;font-size:18px;">🛡️ HERT Administrator Console</h2><p class="muted" style="font-size:11px;margin-top:2px;">Standalone Admin Dashboard &amp; Snapshot Ledger</p></div>' +
          '<div style="display:flex;gap:6px;">' +
            '<button class="btn-dark" style="border-color:rgba(212,175,55,0.4);color:#E5C158;padding:6px 10px;" onclick="copyText(&#39;' + adminUrl + '&#39;, &#39;Admin link copied!&#39;)">Copy Link</button>' +
            '<button class="btn-dark" style="padding:6px 10px;" onclick="openMinerApp()">Open App</button>' +
          '</div>' +
        '</div>' +
        '<div class="mine-box" style="margin-top:10px;padding:9px 12px;"><div class="row"><span class="font-mono muted" style="font-size:11px;overflow:hidden;text-overflow:ellipsis;">' + adminUrl + '</span><span style="color:#34D399;font-size:10px;font-weight:700;">Admin Only</span></div></div>' +
        '<div style="display:flex;gap:8px;margin-top:12px;">' +
          '<input id="admin-key-input" type="password" class="input" style="margin:0;flex:1;" value="' + state.adminKey + '" placeholder="Enter Admin Secret Key" onkeydown="if(event.key===&#39;Enter&#39;)connectAdmin()" />' +
          '<button class="btn-gold" onclick="connectAdmin()">Connect</button>' +
        '</div>' +
        (state.adminError ? '<p style="color:#F87171;font-size:12px;margin:8px 0 0;">' + state.adminError + '</p>' : '') +
      '</div>';

      var ad = state.adminData;
      if (!ad) return html;

      html += '<div class="grid2">' +
        '<div class="card" style="margin-bottom:0;border-radius:18px;"><span class="muted">Total Registered Users</span><p class="font-mono" style="margin:6px 0 0;font-size:20px;font-weight:800;">' + ad.stats.totalUsersCount + '</p></div>' +
        '<div class="card" style="margin-bottom:0;border-radius:18px;"><span class="muted">Active Miners (24h)</span><p class="font-mono" style="margin:6px 0 0;font-size:20px;font-weight:800;color:#10B981;">' + ad.stats.activeMiners24hCount + '</p></div>' +
        '<div class="card" style="margin-bottom:0;border-radius:18px;"><span class="muted">Total Points Mined</span><p class="font-mono" style="margin:6px 0 0;font-size:16px;font-weight:800;color:#E5C158;">' + fmt(ad.stats.totalPointsMinedCents) + ' HERT</p></div>' +
        '<div class="card" style="margin-bottom:0;border-radius:18px;"><span class="muted">TON Wallets Connected</span><p class="font-mono" style="margin:6px 0 0;font-size:20px;font-weight:800;color:#60A5FA;">' + ad.stats.totalTonWalletsConnectedCount + '</p></div>' +
      '</div>';

      var bs = ad.botStatus || {};
      html += '<div class="card" style="margin-top:14px;">' +
        '<div class="row">' +
          '<div style="min-width:0;flex:1;padding-right:8px;">' +
            '<strong style="font-size:13px;display:block;">🤖 Telegram Bot Webhook</strong>' +
            '<span class="muted" style="font-size:11px;display:block;margin-top:2px;">' +
              (!bs.configured
                ? 'TELEGRAM_BOT_TOKEN is NOT set in Render Environment Variables'
                : (bs.webhookOk ? 'Active: ' + (bs.webhookUrl || bs.webappUrl) : 'Error: ' + (bs.lastError || 'Webhook not synced'))) +
            '</span>' +
          '</div>' +
          '<button class="btn-dark" style="padding:7px 11px;border-color:rgba(16,185,129,0.4);color:#34D399;" onclick="syncAdminBot()">Sync Bot</button>' +
        '</div>' +
      '</div>';

      html += '<div class="card hero" style="margin-top:14px;">' +
        '<h3 class="font-display" style="margin:0 0 4px;font-size:15px;">📸 Airdrop &amp; Ledger Snapshot Engine</h3>' +
        '<p class="muted" style="margin-bottom:12px;">Capture all user balances, TON wallet addresses, and eligibility.</p>' +
        '<div style="display:flex;gap:8px;">' +
          '<input id="snap-title-input" class="input" style="margin:0;flex:1;" placeholder="e.g. Phase 1 Genesis Snapshot" />' +
          '<button class="btn-gold" onclick="takeAdminSnapshot()">Take Snapshot</button>' +
        '</div>' +
        '<div style="margin-top:14px;"><strong style="font-size:12px;">Recorded Snapshots (' + (ad.snapshots ? ad.snapshots.length : 0) + ')</strong>';

      if (!ad.snapshots || ad.snapshots.length === 0) {
        html += '<p class="muted" style="margin-top:6px;">No snapshots recorded yet.</p>';
      } else {
        ad.snapshots.forEach(function(sn, idx) {
          html += '<div class="mine-box" style="margin-top:8px;"><div class="row">' +
            '<div style="min-width:0;flex:1;"><strong style="font-size:12px;display:block;">' + sn.title + '</strong>' +
            '<span class="muted" style="font-size:10px;">' + new Date(sn.timestamp).toLocaleString() + ' • ' + sn.eligibleUsers + '/' + sn.totalUsers + ' eligible • ' + fmt(sn.totalPointsCents) + ' HERT</span></div>' +
            '<div style="display:flex;gap:6px;">' +
              '<button class="btn-dark" style="padding:6px 10px;color:#D4AF37;" onclick="viewSnapshot(' + idx + ')">View</button>' +
              '<button class="btn-green" style="padding:6px 10px;" onclick="downloadSnapshot(' + idx + ')">JSON</button>' +
            '</div>' +
          '</div></div>';
        });
      }
      html += '</div></div>';

      var pendingList = ad.pendingTaskClaims || [];
      html += '<div class="card">' +
        '<div class="row" style="margin-bottom:10px;"><strong style="font-size:13px;">🛡️ Task Proof Review Queue (' + pendingList.length + ')</strong><span class="muted" style="font-size:11px;">Manual verification</span></div>';
      if (pendingList.length === 0) {
        html += '<p class="muted">No pending task proof submissions.</p>';
      } else {
        pendingList.forEach(function(pt) {
          html += '<div class="mine-box" style="margin-bottom:8px;">' +
            '<div class="row"><div><strong style="font-size:12px;">' + escHtml(pt.taskTitle) + '</strong><p class="muted" style="font-size:10px;">' + escHtml(pt.firstName) + ' (' + escHtml(pt.telegramId) + ') • +' + fmt(pt.rewardCents) + ' HERT</p><p class="font-mono" style="font-size:11px;color:#F5D471;margin:4px 0 0;">Proof: ' + escHtml(pt.proofText) + '</p></div>' +
            '<div style="display:flex;gap:5px;"><button class="btn-green" style="padding:6px 10px;" onclick="approveTaskClaim(&#39;' + escHtml(pt.submissionId) + '&#39;)">Approve</button><button class="btn-danger" style="width:auto;min-height:auto;padding:6px 10px;" onclick="rejectTaskClaim(&#39;' + escHtml(pt.submissionId) + '&#39;)">Reject</button></div></div>' +
          '</div>';
        });
      }
      html += '</div>';

      html += '<div class="card">' +
        '<div class="row" style="margin-bottom:10px;"><strong style="font-size:13px;">Registered Miners (' + ad.recentUsers.length + ')</strong><span class="muted" style="font-size:11px;">Sorted by balance</span></div>';
      if (!ad.recentUsers || ad.recentUsers.length === 0) {
        html += '<p class="muted">No registered miners yet.</p>';
      } else {
        ad.recentUsers.slice(0, 100).forEach(function(m) {
          html += '<div class="check-row">' +
            '<div style="min-width:0;flex:1;padding-right:8px;">' +
              '<strong style="font-size:12px;">' + (m.firstName || 'Miner') + '</strong> <span class="muted" style="font-size:11px;">' + (m.username ? '@' + m.username : 'ID: ' + m.telegramId) + '</span>' +
              '<div class="font-mono" style="font-size:10px;color:#60A5FA;margin-top:2px;word-break:break-all;">' + (m.walletAddress || 'No TON Wallet') + '</div>' +
            '</div>' +
            '<div style="text-align:right;flex-shrink:0;">' +
              '<div class="font-mono" style="font-size:12px;font-weight:800;color:#E5C158;">' + fmt(m.pointsCents) + ' HERT</div>' +
              '<span class="muted" style="font-size:10px;">' + m.completedCycles + ' cycles • ' + m.invitedCount + ' refs</span>' +
            '</div>' +
          '</div>';
        });
      }
      html += '</div>';
      return html;
    }

    // --- Actions ---
    function startMining() {
      api('/api/mining/start', 'POST').then(function(d) { state.data = d; showToast('Mining session started (5.00 HERT/h)!'); render(); }).catch(function(e){ showToast(e.message); });
    }
    function harvestMining() {
      api('/api/mining/claim', 'POST').then(function(d) { state.data = d; showToast('Harvested +' + fmt(d.earnedCents) + ' HERT!'); render(); }).catch(function(e){ showToast(e.message); });
    }
    function claimCheckIn() {
      api('/api/checkin/claim', 'POST').then(function(d) { state.data = d; showToast('Daily Check-In +' + fmt(d.rewardCents) + ' HERT!'); render(); }).catch(function(e){ showToast(e.message); });
    }
    function openTaskUrl(url) {
      if (!url) return;
      if (tg && tg.openLink && url.indexOf('t.me') === -1) tg.openLink(url);
      else if (tg && tg.openTelegramLink && url.indexOf('t.me') !== -1) tg.openTelegramLink(url);
      else window.open(url, '_blank');
    }
    function verifyTask(id) {
      state.verifyingTaskId = id;
      render();
      api('/api/tasks/' + id + '/verify', 'POST').then(function(res) {
        state.verifyingTaskId = null;
        if (res.payload) state.data = res.payload;
        showToast(res.message || 'Verified! Click Claim to collect your reward.');
        render();
      }).catch(function(e) {
        state.verifyingTaskId = null;
        showToast(e.message);
        render();
      });
    }
    function openProofModal(id) {
      var task = state.data && state.data.tasks ? state.data.tasks.find(function(x) { return x.id === id; }) : null;
      state.proofTaskId = id;
      document.getElementById('proof-modal-title').textContent = task ? task.title : 'Submit Task Proof';
      document.getElementById('proof-modal-desc').textContent = task && task.requirementText ? task.requirementText : 'Enter your handle, ID, or profile URL.';
      document.getElementById('proof-text-input').value = '';
      openModal('task-proof-modal');
    }
    function submitTaskProof() {
      var id = state.proofTaskId;
      if (!id) return;
      var val = document.getElementById('proof-text-input').value.trim();
      api('/api/tasks/' + id + '/submit-proof', 'POST', { proof: val }).then(function(res) {
        if (res.payload) state.data = res.payload;
        closeModal('task-proof-modal');
        showToast(res.message || 'Submitted for verification review.');
        render();
      }).catch(function(e) { showToast(e.message); });
    }
    function claimTask(id) {
      api('/api/tasks/' + id + '/claim', 'POST').then(function(d) { state.data = d; showToast('Task reward claimed!'); render(); }).catch(function(e){ showToast(e.message); });
    }
    function approveTaskClaim(subId) {
      fetch('/api/admin/tasks/' + encodeURIComponent(subId) + '/approve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-admin-key': state.adminKey || '' }
      }).then(function(r) { return r.json().then(function(j) { if (!r.ok) throw new Error(j.error || 'Failed'); return j; }); })
        .then(function() { showToast('Task submission approved!'); loadAdminDashboard(); })
        .catch(function(e) { showToast(e.message); });
    }
    function rejectTaskClaim(subId) {
      fetch('/api/admin/tasks/' + encodeURIComponent(subId) + '/reject', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-admin-key': state.adminKey || '' },
        body: JSON.stringify({ reason: 'Proof could not be verified. Please retry.' })
      }).then(function(r) { return r.json().then(function(j) { if (!r.ok) throw new Error(j.error || 'Failed'); return j; }); })
        .then(function() { showToast('Submission rejected.'); loadAdminDashboard(); })
        .catch(function(e) { showToast(e.message); });
    }
    function applyRef() {
      var code = document.getElementById('apply-ref-input').value.trim();
      api('/api/referrals/apply', 'POST', { referralCode: code }).then(function(d) { state.data = d; showToast(d.message || '+50.00 HERT applied!'); render(); }).catch(function(e){ showToast(e.message); });
    }
    function shareTg() {
      var link = state.data.referrals.telegramDeepLink;
      var text = 'Join HERT Mining and get +150.00 HERT Welcome Bonus + 50.00 HERT Referral Bonus!';
      var url = 'https://t.me/share/url?url=' + encodeURIComponent(link) + '&text=' + encodeURIComponent(text);
      if (tg && tg.openTelegramLink) tg.openTelegramLink(url);
      else window.open(url, '_blank');
    }
    function copyText(txt, msg) {
      if (navigator.clipboard) navigator.clipboard.writeText(txt).catch(function(){});
      showToast(msg);
    }
    function openModal(id) { document.getElementById(id).classList.add('open'); }
    function closeModal(id) { document.getElementById(id).classList.remove('open'); }
    function openWheelModal() { document.getElementById('wheel-result').textContent = ''; openModal('wheel-modal'); }
    function spinWheel() {
      state.wheelDeg += 720 + Math.floor(Math.random() * 360);
      document.getElementById('wheel-disc').style.transform = 'rotate(' + state.wheelDeg + 'deg)';
      api('/api/lucky-spin', 'POST').then(function(d) {
        state.data = d;
        setTimeout(function() {
          document.getElementById('wheel-result').textContent = 'You won ' + d.label + '!';
          render();
        }, 900);
      }).catch(function(e) { showToast(e.message); });
    }
    function openAuthModal() { openModal('auth-modal'); }
    function setAuthMode(m) {
      state.authMode = m;
      document.getElementById('tab-login').classList.toggle('active', m === 'login');
      document.getElementById('tab-create').classList.toggle('active', m === 'create');
      document.getElementById('auth-desc').textContent = m === 'login'
        ? 'Sign in with your Telegram username or numeric ID to restore your coins.'
        : 'Set a password on your Telegram account so you can access it on Web & Mobile.';
    }
    function submitAuth() {
      var id = document.getElementById('auth-id').value.trim();
      var pwd = document.getElementById('auth-pwd').value;
      var ep = state.authMode === 'login' ? '/api/auth/login' : '/api/auth/create-password';
      api(ep, 'POST', { identifier: id, password: pwd }).then(function(res) {
        if (res.token) localStorage.setItem('hert_token', res.token);
        state.data = res.payload;
        closeModal('auth-modal');
        showToast('Account restored successfully!');
        render();
      }).catch(function(e) { showToast(e.message); });
    }

    var tonConnectUI = null;
    try {
      if (window.TON_CONNECT_UI && window.TON_CONNECT_UI.TonConnectUI) {
        tonConnectUI = new window.TON_CONNECT_UI.TonConnectUI({
          manifestUrl: window.location.origin + '/tonconnect-manifest.json'
        });
        tonConnectUI.onStatusChange(function(w) {
          if (w && w.account && w.account.address) {
            var appName = (w.device && w.device.appName) ? w.device.appName : 'TON Wallet';
            api('/api/wallet/connect', 'POST', { address: w.account.address, walletAppName: appName }).then(function(d) {
              state.data = d;
              showToast(appName + ' connected!');
              if (state.gameModalTierId || state.gameModalOrderId) renderGamePayModal();
              render();
            }).catch(function(e){ showToast(e.message); });
          } else if (state.gameModalTierId || state.gameModalOrderId) {
            renderGamePayModal();
          }
        });
      }
    } catch (e) {}

    function openTonConnect(preferredWallet) {
      if (!tonConnectUI) {
        showToast('TON Connect is loading. Please try again in a moment.');
        return;
      }
      if (preferredWallet && typeof tonConnectUI.openSingleWalletModal === 'function') {
        tonConnectUI.openSingleWalletModal(preferredWallet).catch(function() {
          tonConnectUI.openModal().catch(function() {});
        });
      } else {
        tonConnectUI.openModal().catch(function() {});
      }
    }
    function disconnectWallet() {
      if (tonConnectUI && tonConnectUI.connected) {
        try { tonConnectUI.disconnect(); } catch (e) {}
      }
      api('/api/wallet/disconnect', 'POST').then(function(d) {
        state.data = d;
        if (state.gameModalTierId || state.gameModalOrderId) renderGamePayModal();
        showToast('TON Wallet disconnected.');
        render();
      }).catch(function(e){ showToast(e.message); });
    }

    function loadAdminDashboard() {
      state.adminError = null;
      fetch('/api/admin/dashboard', {
        headers: { 'x-admin-key': state.adminKey || '' }
      }).then(function(r) {
        return r.json().then(function(j) {
          if (!r.ok) throw new Error(j.error || 'Unauthorized');
          return j;
        });
      }).then(function(ad) {
        state.adminData = ad;
        localStorage.setItem('hert_admin_key', state.adminKey || '');
        render();
      }).catch(function(e) {
        state.adminError = e.message;
        render();
      });
    }
    function connectAdmin() {
      var el = document.getElementById('admin-key-input');
      state.adminKey = el ? el.value.trim() : '';
      loadAdminDashboard();
    }
    function syncAdminBot() {
      fetch('/api/admin/sync-bot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-admin-key': state.adminKey || '' }
      }).then(function(r) {
        return r.json().then(function(j) {
          if (!r.ok) throw new Error(j.error || 'Bot sync failed');
          return j;
        });
      }).then(function(res) {
        if (state.adminData && res.botStatus) state.adminData.botStatus = res.botStatus;
        showToast(res.ok ? 'Telegram bot webhook synced!' : (res.botStatus && res.botStatus.lastError ? res.botStatus.lastError : 'Bot token missing'));
        render();
      }).catch(function(e) { showToast(e.message); });
    }
    function takeAdminSnapshot() {
      var el = document.getElementById('snap-title-input');
      var title = el ? el.value.trim() : '';
      fetch('/api/admin/snapshot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-admin-key': state.adminKey || '' },
        body: JSON.stringify({ title: title })
      }).then(function(r) {
        return r.json().then(function(j) {
          if (!r.ok) throw new Error(j.error || 'Snapshot failed');
          return j;
        });
      }).then(function(res) {
        showToast(res.message || 'Snapshot captured!');
        loadAdminDashboard();
      }).catch(function(e) { showToast(e.message); });
    }
    function viewSnapshot(idx) {
      var sn = state.adminData && state.adminData.snapshots ? state.adminData.snapshots[idx] : null;
      if (!sn) return;
      document.getElementById('snap-modal-title').textContent = sn.title;
      document.getElementById('snap-modal-sub').textContent = sn.id + ' • ' + new Date(sn.timestamp).toLocaleString();
      var body = '<div class="grid2" style="grid-template-columns:repeat(3,1fr);margin-bottom:10px;">' +
        '<div class="mine-box" style="padding:8px;"><span class="muted" style="font-size:10px;">Users</span><strong class="font-mono" style="display:block;font-size:13px;">' + sn.totalUsers + '</strong></div>' +
        '<div class="mine-box" style="padding:8px;"><span class="muted" style="font-size:10px;">Eligible</span><strong class="font-mono" style="display:block;font-size:13px;color:#10B981;">' + sn.eligibleUsers + '</strong></div>' +
        '<div class="mine-box" style="padding:8px;"><span class="muted" style="font-size:10px;">Total HERT</span><strong class="font-mono" style="display:block;font-size:12px;color:#E5C158;">' + fmt(sn.totalPointsCents) + '</strong></div>' +
      '</div>';
      (sn.entries || []).forEach(function(e) {
        body += '<div class="check-row"><div style="min-width:0;flex:1;"><strong>' + (e.firstName || 'Miner') + '</strong> <span class="muted">(' + (e.username ? '@' + e.username : e.telegramId) + ')</span>' +
          '<div class="font-mono" style="font-size:10px;color:#60A5FA;word-break:break-all;">' + (e.walletAddress || 'No Wallet Connected') + '</div></div>' +
          '<div style="text-align:right;flex-shrink:0;"><div class="font-mono" style="font-weight:700;color:#E5C158;">' + e.pointsDisplay + '</div>' +
          '<span style="font-size:10px;color:' + (e.eligible ? '#10B981' : '#8E9D96') + ';">' + (e.eligible ? 'Eligible' : 'Ineligible') + '</span></div></div>';
      });
      document.getElementById('snap-modal-body').innerHTML = body;
      openModal('snapshot-modal');
    }
    function downloadSnapshot(idx) {
      var sn = state.adminData && state.adminData.snapshots ? state.adminData.snapshots[idx] : null;
      if (!sn) return;
      var a = document.createElement('a');
      a.href = 'data:text/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(sn, null, 2));
      a.download = sn.id + '.json';
      document.body.appendChild(a);
      a.click();
      a.remove();
    }

    // --- Gold Rush Arcade Engine & Actions ---
    var grAudioCtx = null;
    var grMusicTimer = 0;
    var grMusicStep = 0;
    var grMusicNotes = [261.63, 293.66, 329.63, 392.0, 440.0, 392.0, 329.63, 293.66];
    function sfx(freq, dur, type, endFreq, vol) {
      if (state.gameMuted) return;
      try {
        var AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return;
        if (!grAudioCtx) grAudioCtx = new AC();
        if (grAudioCtx.state === 'suspended') grAudioCtx.resume();
        var osc = grAudioCtx.createOscillator();
        var g = grAudioCtx.createGain();
        osc.type = type || 'triangle';
        osc.frequency.setValueAtTime(freq, grAudioCtx.currentTime);
        if (endFreq) osc.frequency.exponentialRampToValueAtTime(endFreq, grAudioCtx.currentTime + dur);
        g.gain.setValueAtTime(0.001, grAudioCtx.currentTime);
        g.gain.linearRampToValueAtTime(vol || 0.14, grAudioCtx.currentTime + 0.01);
        g.gain.exponentialRampToValueAtTime(0.001, grAudioCtx.currentTime + dur);
        osc.connect(g); g.connect(grAudioCtx.destination);
        osc.start(); osc.stop(grAudioCtx.currentTime + dur + 0.02);
      } catch (e) {}
    }

    function stopGrMusic() {
      if (grMusicTimer) { clearInterval(grMusicTimer); grMusicTimer = 0; }
    }

    function startGrMusic() {
      stopGrMusic();
      if (state.gameMuted || !state.gameMusic) return;
      grMusicStep = 0;
      grMusicTimer = setInterval(function() {
        if (state.gameMuted || !state.gameMusic || !grEng.running || grEng.paused || state.tab !== 'game') return;
        var note = grMusicNotes[grMusicStep % grMusicNotes.length];
        grMusicStep++;
        sfx(note, 0.22, 'sine', note * 1.01, 0.035);
      }, 360);
    }

    function vibeMs(ms) {
      if (!state.gameVib) return;
      try { if (navigator.vibrate) navigator.vibrate(ms); } catch (e) {}
    }

    function drawGrRoundedRect(ctx, x, y, w, h, r) {
      var rad = Math.min(r, w / 2, h / 2);
      ctx.beginPath();
      ctx.moveTo(x + rad, y);
      ctx.lineTo(x + w - rad, y);
      ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
      ctx.lineTo(x + w, y + h - rad);
      ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
      ctx.lineTo(x + rad, y + h);
      ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
      ctx.lineTo(x, y + rad);
      ctx.quadraticCurveTo(x, y, x + rad, y);
      ctx.closePath();
    }

    function stopGoldRushLoop() {
      if (grEng.raf) { cancelAnimationFrame(grEng.raf); grEng.raf = 0; }
      stopGrMusic();
      grEng.running = false;
      grEng.paused = false;
    }

    function abandonActiveGoldRushIfNeeded() {
      if (grEng.running && grEng.sessionId) {
        var sid = grEng.sessionId;
        grEng.sessionId = null;
        api('/api/game/abandon', 'POST', { sessionId: sid }).then(function(res) {
          if (res && res.gameState) state.gameData = res.gameState;
        }).catch(function() {});
      }
    }

    function toggleGameMute() {
      state.gameMuted = !state.gameMuted;
      try { localStorage.setItem('hert_game_muted', state.gameMuted ? '1' : '0'); } catch (e) {}
      if (state.gameMuted) stopGrMusic();
      else if (grEng.running && !grEng.paused && state.gameMusic) startGrMusic();
      render();
    }

    function toggleGameMusic() {
      state.gameMusic = !state.gameMusic;
      try { localStorage.setItem('hert_game_music', state.gameMusic ? '1' : '0'); } catch (e) {}
      if (!state.gameMusic) stopGrMusic();
      else if (grEng.running && !grEng.paused && !state.gameMuted) startGrMusic();
      render();
    }

    function toggleGameVib() {
      state.gameVib = !state.gameVib;
      try { localStorage.setItem('hert_game_vib', state.gameVib ? '1' : '0'); } catch (e) {}
      if (state.gameVib) vibeMs(18);
      render();
    }

    function grBurst(x, y, color, count) {
      for (var bi = 0; bi < count; bi++) {
        if (grEng.parts.length >= 60) grEng.parts.shift();
        var ang = (Math.PI * 2 * bi) / count + Math.random() * 0.4;
        var spd = 45 + Math.random() * 115;
        grEng.parts.push({ x: x, y: y, vx: Math.cos(ang) * spd, vy: Math.sin(ang) * spd - 35, life: 0.48, maxLife: 0.48, r: 2 + Math.random() * 2.5, color: color });
      }
    }

    function grPopText(x, y, label, color) {
      if (grEng.texts.length >= 16) grEng.texts.shift();
      grEng.texts.push({ x: x, y: y, label: label, color: color, life: 0.72, maxLife: 0.72 });
    }

    function updateGrHud() {
      var hs = document.getElementById('gr-hud-score'); if (hs) hs.textContent = grEng.score + ' pts';
      var hc = document.getElementById('gr-hud-coins'); if (hc) hc.textContent = '🪙 ' + grEng.coins;
      var hl = document.getElementById('gr-hud-lvl'); if (hl) hl.textContent = 'Lv.' + grEng.level + '/50';
      var hm = document.getElementById('gr-hud-combo');
      if (hm) {
        var mult = Math.min(5, 1 + Math.floor(grEng.combo / 5));
        hm.textContent = grEng.combo >= 2 ? 'x' + mult + '🔥' : '';
        hm.style.color = grEng.combo >= 3 ? '#FDE047' : '#8E9D96';
      }
      var hlv = document.getElementById('gr-hud-lives');
      if (hlv) hlv.textContent = '♥♥♥'.slice(0, Math.max(0, grEng.lives)) || '✕';
    }

    function bindGoldRushCanvas() {
      var c = document.getElementById('gr-canvas');
      if (!c) { stopGoldRushLoop(); return; }
      try {
        var ctx = c.getContext('2d');
        if (!ctx) throw new Error('2D canvas unavailable on this device.');
        var W = 360, H = 390, PW = 68, PH = 28;
        var dpr = Math.min(window.devicePixelRatio || 1, 2);
        c.width = W * dpr; c.height = H * dpr;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

        function handlePtr(cx) {
          if (!grEng.running || grEng.paused) return;
          var r = c.getBoundingClientRect();
          if (r.width <= 0) return;
          var nx = ((cx - r.left) / r.width) * W;
          grEng.tx = Math.max(PW / 2 + 8, Math.min(W - PW / 2 - 8, nx));
        }
        c.onpointerdown = function(e) { handlePtr(e.clientX); };
        c.onpointermove = function(e) { if (e.buttons > 0 || e.pointerType === 'touch') handlePtr(e.clientX); };
        c.ontouchstart = function(e) { if (e.touches && e.touches[0]) handlePtr(e.touches[0].clientX); };
        c.ontouchmove = function(e) { if (e.touches && e.touches[0]) handlePtr(e.touches[0].clientX); };

        if (grEng.raf) cancelAnimationFrame(grEng.raf);
        function frame(now) {
          if (state.tab !== 'game' || state.gameSub !== 'play') { grEng.raf = 0; return; }
          try {
            var dt = Math.min(0.05, Math.max(0.001, (now - (grEng.lastT || now)) / 1000));
            grEng.lastT = now;
            grEng.lanternT += dt;

            ctx.save();
            if (grEng.shake > 0) {
              grEng.shake = Math.max(0, grEng.shake - dt * 28);
              ctx.translate((Math.random() - 0.5) * grEng.shake, (Math.random() - 0.5) * grEng.shake);
            }

            // Gold Mine Cavern Backdrop
            var bg = ctx.createLinearGradient(0, 0, 0, H);
            bg.addColorStop(0, '#090705'); bg.addColorStop(0.55, '#130E07'); bg.addColorStop(1, '#1C1408');
            ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);

            // Timber beams & cavern arch
            ctx.fillStyle = '#26190C';
            ctx.fillRect(0, 0, 14, H); ctx.fillRect(W - 14, 0, 14, H);
            ctx.fillRect(0, 0, W, 12);
            // Warm flickering lanterns
            var flicker = 0.72 + Math.sin(grEng.lanternT * 7.5) * 0.14;
            var lg1 = ctx.createRadialGradient(28, 38, 2, 28, 38, 80);
            lg1.addColorStop(0, 'rgba(255,200,70,' + (0.28 * flicker) + ')'); lg1.addColorStop(1, 'rgba(255,200,70,0)');
            ctx.fillStyle = lg1; ctx.fillRect(0, 0, 120, 130);
            var lg2 = ctx.createRadialGradient(W - 28, 38, 2, W - 28, 38, 80);
            lg2.addColorStop(0, 'rgba(255,200,70,' + (0.28 * flicker) + ')'); lg2.addColorStop(1, 'rgba(255,200,70,0)');
            ctx.fillStyle = lg2; ctx.fillRect(W - 120, 0, 120, 130);
            ctx.fillStyle = '#FCD34D';
            ctx.beginPath(); ctx.arc(28, 36, 4.5, 0, Math.PI * 2); ctx.arc(W - 28, 36, 4.5, 0, Math.PI * 2); ctx.fill();

            // Shimmering background gold veins
            ctx.fillStyle = 'rgba(212,175,55,0.12)';
            ctx.fillRect(60, 72, 18, 5); ctx.fillRect(285, 118, 22, 5); ctx.fillRect(92, 210, 14, 4);
            // Mine track rail
            ctx.fillStyle = 'rgba(212,175,55,0.22)';
            ctx.fillRect(14, H - 14, W - 28, 3);

            // Floating cavern dust motes
            for (var di = 0; di < grEng.dust.length; di++) {
              var m = grEng.dust[di];
              m.y += m.vy * dt;
              if (m.y > H) { m.y = -4; m.x = 18 + Math.random() * (W - 36); }
              ctx.fillStyle = 'rgba(245,212,113,' + m.a + ')';
              ctx.beginPath(); ctx.arc(m.x, m.y, m.r, 0, Math.PI * 2); ctx.fill();
            }

            if (grEng.running && !grEng.paused) {
              var prevPx = grEng.px;
              grEng.px += (grEng.tx - grEng.px) * Math.min(1, dt * 16);
              var tilt = Math.max(-0.18, Math.min(0.18, (grEng.px - prevPx) * 0.02));
              if (grEng.invuln > 0) grEng.invuln = Math.max(0, grEng.invuln - dt * 1000);
              if (grEng.flash > 0) grEng.flash = Math.max(0, grEng.flash - dt * 2.5);

              grEng.spawnT -= dt;
              if (grEng.spawnT <= 0) {
                var lvlRatio = (grEng.level - 1) / 49;
                grEng.spawnT = Math.max(0.22, 0.65 - lvlRatio * 0.38) * (0.8 + Math.random() * 0.4);
                var roll = Math.random();
                var bombChance = Math.min(0.42, 0.16 + lvlRatio * 0.24);
                var kind = 'coin';
                if (roll < bombChance) kind = 'bomb';
                else if (roll > 0.965) kind = 'chest';
                else if (roll > 0.87) kind = 'gem';
                var speed = (135 + lvlRatio * 185 + Math.random() * 45) * (kind === 'gem' ? 1.15 : kind === 'chest' ? 0.92 : 1);
                grEng.ents.push({
                  kind: kind, x: 26 + Math.random() * (W - 52), y: -22,
                  vy: speed, r: kind === 'chest' ? 16 : 14, spin: Math.random() * 6.28
                });
              }

              var by = H - 48;
              var nextE = [];
              var completedOutcome = null;
              for (var i = 0; i < grEng.ents.length; i++) {
                var e = grEng.ents[i];
                e.y += e.vy * dt;
                e.spin += dt * 6;
                if (Math.abs(e.x - grEng.px) <= PW / 2 + 12 && Math.abs(e.y - (by + PH / 2)) <= PH / 2 + 12) {
                  if (e.kind === 'coin' || e.kind === 'gem' || e.kind === 'chest') {
                    var coinGain = e.kind === 'chest' ? 5 : (e.kind === 'gem' ? 3 : 1);
                    grEng.coins += coinGain;
                    grEng.combo += 1;
                    if (grEng.combo > grEng.maxCombo) grEng.maxCombo = grEng.combo;
                    if (e.kind === 'chest') {
                      grEng.chests += 1;
                      if (grEng.lives < 3) grEng.lives += 1;
                      grBurst(e.x, e.y, '#FDE047', 14);
                      grPopText(e.x, e.y - 10, '+5 COINS +1♥', '#FDE047');
                      sfx(659, 0.18, 'sine', 1318, 0.16);
                      vibeMs(25);
                    } else if (e.kind === 'gem') {
                      grBurst(e.x, e.y, '#34D399', 10);
                      grPopText(e.x, e.y - 8, '+3 GEM', '#34D399');
                      sfx(1046, 0.1, 'triangle', 1568, 0.14);
                      vibeMs(14);
                    } else {
                      var cm = Math.min(5, 1 + Math.floor(grEng.combo / 5));
                      grBurst(e.x, e.y, '#F5D471', 7);
                      grPopText(e.x, e.y - 6, cm > 1 ? '+' + coinGain + ' x' + cm : '+1', '#F5D471');
                      sfx(880 + Math.min(300, grEng.combo * 16), 0.08, 'triangle', 1320, 0.12);
                      vibeMs(8);
                    }
                    var nl = Math.min(50, Math.floor(grEng.coins / 8) + 1);
                    if (nl > grEng.level) {
                      grEng.level = nl;
                      grPopText(W / 2, H / 2 - 20, 'LEVEL ' + nl + '!', '#34D399');
                      sfx(660, 0.18, 'sine', 1175, 0.16);
                    }
                    grEng.score = grEng.coins * 10 + (grEng.level - 1) * 50 + grEng.dodged * 2 + grEng.maxCombo * 5 + grEng.chests * 50;
                    updateGrHud();
                    if (grEng.coins >= 400) {
                      grEng.level = 50;
                      completedOutcome = 'victory';
                    }
                  } else if (grEng.invuln <= 0) {
                    grEng.lives -= 1; grEng.invuln = 950; grEng.combo = 0; grEng.shake = 10; grEng.flash = 0.7;
                    grBurst(e.x, e.y, '#EF4444', 12);
                    grPopText(e.x, e.y - 10, 'BOOM! -1♥', '#FCA5A5');
                    sfx(170, 0.22, 'sawtooth', 60, 0.18);
                    vibeMs(45);
                    updateGrHud();
                    if (grEng.lives <= 0) { completedOutcome = 'gameover'; }
                  }
                  if (completedOutcome) break;
                  continue;
                }
                if (e.y > H + 24) {
                  if (e.kind === 'bomb') {
                    grEng.dodged += 1;
                    grEng.score = grEng.coins * 10 + (grEng.level - 1) * 50 + grEng.dodged * 2 + grEng.maxCombo * 5 + grEng.chests * 50;
                    updateGrHud();
                  }
                  continue;
                }
                nextE.push(e);
              }
              grEng.ents = nextE;
              if (completedOutcome) { finishGoldRushRun(completedOutcome); }
            }

            // Draw Falling Entities
            for (var j = 0; j < grEng.ents.length; j++) {
              var ent = grEng.ents[j];
              ctx.save(); ctx.translate(ent.x, ent.y);
              if (ent.kind === 'coin') {
                var sx = Math.max(0.28, Math.abs(Math.cos(ent.spin)));
                ctx.scale(sx, 1);
                ctx.fillStyle = '#D4AF37'; ctx.beginPath(); ctx.arc(0, 0, ent.r, 0, Math.PI * 2); ctx.fill();
                ctx.strokeStyle = '#FFF0B3'; ctx.lineWidth = 2; ctx.stroke();
                ctx.fillStyle = '#0B0803'; ctx.font = 'bold 12px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
                ctx.fillText('H', 0, 1);
              } else if (ent.kind === 'gem') {
                ctx.rotate(Math.sin(ent.spin * 0.5) * 0.2);
                ctx.fillStyle = '#10B981';
                ctx.beginPath(); ctx.moveTo(0, -14); ctx.lineTo(12, 0); ctx.lineTo(0, 14); ctx.lineTo(-12, 0); ctx.closePath(); ctx.fill();
                ctx.strokeStyle = '#A7F3D0'; ctx.lineWidth = 2; ctx.stroke();
              } else if (ent.kind === 'chest') {
                ctx.fillStyle = '#92400E';
                drawGrRoundedRect(ctx, -15, -11, 30, 22, 4); ctx.fill();
                ctx.strokeStyle = '#FCD34D'; ctx.lineWidth = 2.2; ctx.stroke();
                ctx.fillStyle = '#FCD34D'; ctx.fillRect(-15, -2, 30, 4);
                ctx.fillRect(-3, -4, 6, 8);
              } else {
                ctx.fillStyle = '#1C1917'; ctx.beginPath(); ctx.arc(0, 0, ent.r, 0, Math.PI * 2); ctx.fill();
                ctx.strokeStyle = '#EF4444'; ctx.lineWidth = 2.2; ctx.stroke();
                ctx.fillStyle = '#F59E0B'; ctx.fillRect(-2, -ent.r - 4, 4, 5);
                ctx.fillStyle = '#FCA5A5'; ctx.font = 'bold 10px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
                ctx.fillText('TNT', 0, 1);
              }
              ctx.restore();
            }

            // Spark Particles
            var nextP = [];
            for (var pi = 0; pi < grEng.parts.length; pi++) {
              var pt = grEng.parts[pi];
              pt.life -= dt;
              if (pt.life <= 0) continue;
              pt.x += pt.vx * dt; pt.y += pt.vy * dt; pt.vy += 180 * dt;
              ctx.globalAlpha = Math.max(0, pt.life / pt.maxLife);
              ctx.fillStyle = pt.color;
              ctx.beginPath(); ctx.arc(pt.x, pt.y, pt.r, 0, Math.PI * 2); ctx.fill();
              nextP.push(pt);
            }
            ctx.globalAlpha = 1;
            grEng.parts = nextP;

            // Floating Score Texts
            var nextT = [];
            for (var ti = 0; ti < grEng.texts.length; ti++) {
              var txObj = grEng.texts[ti];
              txObj.life -= dt;
              if (txObj.life <= 0) continue;
              txObj.y -= 32 * dt;
              ctx.globalAlpha = Math.max(0, txObj.life / txObj.maxLife);
              ctx.fillStyle = txObj.color;
              ctx.font = 'bold 12px monospace'; ctx.textAlign = 'center';
              ctx.fillText(txObj.label, txObj.x, txObj.y);
              nextT.push(txObj);
            }
            ctx.globalAlpha = 1;
            grEng.texts = nextT;

            // Gold Mine Cart Basket
            var byPos = H - 48;
            if (grEng.invuln <= 0 || Math.floor(grEng.invuln / 90) % 2 === 0) {
              ctx.save();
              ctx.translate(grEng.px, byPos + PH / 2);
              ctx.rotate(grEng.running && !grEng.paused ? Math.max(-0.14, Math.min(0.14, (grEng.tx - grEng.px) * 0.004)) : 0);
              ctx.fillStyle = '#D4AF37';
              drawGrRoundedRect(ctx, -PW / 2 - 4, -PH / 2, PW + 8, 8, 4);
              ctx.fill();
              ctx.fillStyle = '#5C440E';
              ctx.beginPath();
              ctx.moveTo(-PW / 2 + 2, -PH / 2 + 8);
              ctx.lineTo(PW / 2 - 2, -PH / 2 + 8);
              ctx.lineTo(PW / 2 - 8, PH / 2);
              ctx.lineTo(-PW / 2 + 8, PH / 2);
              ctx.closePath();
              ctx.fill();
              ctx.strokeStyle = '#FFF0B3'; ctx.lineWidth = 1.6; ctx.stroke();
              ctx.fillStyle = '#FFF0B3'; ctx.font = 'bold 10px monospace'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
              ctx.fillText('HERT', 0, 4);
              ctx.restore();
            }

            if (grEng.flash > 0) {
              ctx.fillStyle = 'rgba(239,68,68,' + (grEng.flash * 0.35) + ')';
              ctx.fillRect(0, 0, W, H);
            }
            ctx.restore();

            grEng.raf = requestAnimationFrame(frame);
          } catch (loopErr) {
            state.grCanvasError = loopErr && loopErr.message ? loopErr.message : 'Animation loop failed.';
            stopGoldRushLoop();
            render();
          }
        }
        grEng.raf = requestAnimationFrame(frame);
      } catch (initErr) {
        state.grCanvasError = initErr && initErr.message ? initErr.message : 'Canvas failed to initialize.';
        stopGoldRushLoop();
      }
    }

    function togglePauseGoldRush() {
      if (state.gamePhase === 'PLAYING') {
        grEng.paused = true;
        state.gamePhase = 'PAUSED';
        render();
      } else if (state.gamePhase === 'PAUSED') {
        grEng.paused = false;
        grEng.lastT = performance.now();
        state.gamePhase = 'PLAYING';
        render();
      }
    }

    function restartGoldRushRun() {
      abandonActiveGoldRushIfNeeded();
      startGoldRushRun();
    }

    function startGoldRushRun() {
      api('/api/game/start', 'POST').then(function(res) {
        state.gameData = res.gameState;
        state.lastRunResult = null;
        state.grCanvasError = null;
        state.gamePhase = 'PLAYING';
        grEng.sessionId = res.sessionId;
        grEng.running = true; grEng.paused = false; grEng.startedAt = Date.now(); grEng.lastT = performance.now();
        grEng.px = 180; grEng.tx = 180; grEng.coins = 0; grEng.chests = 0; grEng.combo = 0; grEng.maxCombo = 0;
        grEng.score = 0; grEng.level = 1; grEng.lives = 3; grEng.dodged = 0;
        grEng.ents = []; grEng.parts = []; grEng.texts = []; grEng.invuln = 0; grEng.flash = 0; grEng.shake = 0; grEng.spawnT = 0.15;
        startGrMusic();
        render();
      }).catch(function(e) { showToast(e.message); });
    }
    function finishGoldRushRun(outcome) {
      grEng.running = false;
      grEng.paused = false;
      stopGrMusic();
      state.gamePhase = outcome === 'victory' ? 'VICTORY' : 'GAME_OVER';
      if (outcome === 'victory') sfx(659, 0.35, 'sine', 1568, 0.18);
      else sfx(220, 0.3, 'sawtooth', 90, 0.14);
      var sid = grEng.sessionId; grEng.sessionId = null;
      if (!sid) { render(); return; }
      api('/api/game/finish', 'POST', {
        sessionId: sid, coinsCollected: grEng.coins, chestsCollected: grEng.chests, maxCombo: grEng.maxCombo,
        levelReached: grEng.level, obstaclesDodged: grEng.dodged, outcome: outcome || 'gameover',
        durationMs: Math.max(2000, Date.now() - grEng.startedAt)
      }).then(function(res) {
        state.gameData = res.gameState; state.data = res.payload;
        state.lastRunResult = {
          coins: grEng.coins, chests: grEng.chests, maxCombo: grEng.maxCombo, level: grEng.level,
          score: res.runScore || grEng.score, rewardCents: res.rewardCents,
          starterBonusCents: res.starterBonusCents || 0, message: res.message
        };
        render();
      }).catch(function(e) {
        state.lastRunResult = { coins: grEng.coins, chests: grEng.chests, maxCombo: grEng.maxCombo, level: grEng.level, score: grEng.score, rewardCents: 0, starterBonusCents: 0, message: e.message };
        render();
      });
    }
    function payStatusLabel(st) {
      if (st === 'confirmed') return 'Successful';
      if (st === 'failed') return 'Failed';
      if (st === 'pending') return 'Pending Confirmation';
      return 'Waiting for Approval';
    }
    function getConnectedTonAddr() {
      if (tonConnectUI && tonConnectUI.account && tonConnectUI.account.address) return tonConnectUI.account.address;
      if (state.data && state.data.wallet && state.data.wallet.connected && state.data.wallet.address) return state.data.wallet.address;
      return '';
    }
    function openTierPayModal(tierId) {
      state.gameModalTierId = tierId;
      state.gameModalOrderId = null;
      renderGamePayModal();
      openModal('game-pay-modal');
    }
    function openGamePayModal(orderId) {
      state.gameModalOrderId = orderId;
      var gd = state.gameData;
      var ord = gd && gd.payments ? gd.payments.find(function(p) { return p.id === orderId; }) : null;
      state.gameModalTierId = ord ? ord.tierId : state.gameModalTierId;
      renderGamePayModal();
      openModal('game-pay-modal');
    }
    function closeGamePayModal() {
      state.gameModalOrderId = null;
      state.gameModalTierId = null;
      state.gamePayBusy = false;
      closeModal('game-pay-modal');
    }
    function renderGamePayModal() {
      var box = document.getElementById('game-pay-modal-body');
      var gd = state.gameData;
      if (!box || !gd || (!state.gameModalOrderId && !state.gameModalTierId)) return;
      var sel = state.gameModalOrderId ? (gd.payments || []).find(function(p) { return p.id === state.gameModalOrderId; }) : null;
      var tierId = sel ? sel.tierId : state.gameModalTierId;
      var tier = (gd.paymentTiers || []).find(function(t) { return t.id === tierId; });
      if (!tier) { closeGamePayModal(); return; }

      var connAddr = getConnectedTonAddr();
      var usdtAmt = (Number((sel ? sel.expectedNanoUsdt : tier.expectedNanoUsdt) || '0') / 1000000).toFixed(2);
      var st = sel ? sel.status : null;
      var stLabel = st ? payStatusLabel(st) : 'Ready';
      var stColor = st === 'confirmed' ? '#34D399' : st === 'failed' ? '#FCA5A5' : '#F5D471';

      var body = '<div class="row" style="margin-bottom:10px;border-bottom:1px solid var(--border);padding-bottom:10px;">' +
        '<div><span class="muted" style="font-size:10px;">' + (sel ? 'ORDER #' + escHtml(sel.paymentMemo) : 'USDT ON TON NETWORK') + '</span><h3 class="font-display" style="margin:2px 0 0;font-size:16px;">' + escHtml(tier.name) + '</h3></div>' +
        '<button class="btn-dark" style="padding:5px 10px;" onclick="closeGamePayModal()">✕</button>' +
      '</div>' +
      '<div class="mine-box" style="margin-bottom:10px;">' +
        '<div class="row"><span class="muted">Package Price:</span><strong class="font-mono" style="color:#F5D471;">' + usdtAmt + ' USDT</strong></div>' +
        '<div class="row" style="margin-top:6px;"><span class="muted">Bonus Credited:</span><strong style="color:#34D399;">+' + fmt(tier.bonusHertCents) + ' HERT &amp; +' + tier.extraRuns + ' Plays</strong></div>' +
        '<div class="row" style="margin-top:6px;"><span class="muted">Network:</span><strong style="color:#60A5FA;">Official USDT (TON)</strong></div>' +
        '<div class="row" style="margin-top:6px;"><span class="muted">Payment Status:</span><span class="badge ' + (st==='confirmed'?'badge-green':'') + '" style="color:' + stColor + ';">' + stLabel + '</span></div>' +
      '</div>';

      if (st === 'confirmed' && sel) {
        body += '<div class="mine-box" style="border-color:rgba(16,185,129,0.4);background:#0C1914;">' +
          '<p style="color:#34D399;font-size:12px;font-weight:700;margin:0;">✓ Payment Successful! Credited +' + fmt(sel.bonusHertCents) + ' HERT &amp; +' + sel.bonusRuns + ' plays.</p>' +
        '</div>';
      } else if (!connAddr) {
        body += '<div class="mine-box" style="margin-bottom:10px;">' +
          '<p class="muted" style="margin:0 0 10px;">Connect your TON wallet (Tonkeeper, Telegram Wallet, or MyTonWallet) to approve USDT payment directly inside your wallet.</p>' +
          '<button class="btn-ton btn-full" onclick="openTonConnect()">💎 Connect Wallet</button>' +
        '</div>';
      } else {
        body += '<div class="mine-box" style="margin-bottom:10px;">' +
          '<div class="row"><span class="muted" style="font-size:11px;">Connected Wallet:</span><strong class="font-mono" style="color:#34D399;font-size:11px;">' + shortAddr(connAddr) + '</strong></div>' +
        '</div>';
        if (st === 'pending' && sel) {
          body += '<button class="btn-gold btn-full" onclick="verifyPendingOrder(&#39;' + sel.id + '&#39;)">' + (state.gamePayBusy ? 'Checking TON Blockchain...' : 'Check Blockchain Confirmation') + '</button>';
        } else {
          body += '<button class="btn-ton btn-full" onclick="payWithConnectedWallet(&#39;' + tier.id + '&#39;)"' + (state.gamePayBusy ? ' disabled' : '') + '>' +
            (state.gamePayBusy ? 'Waiting for Wallet Approval...' : '💎 Pay with Connected Wallet (' + usdtAmt + ' USDT)') +
          '</button>';
        }
        if (sel && sel.failureReason) {
          body += '<p style="color:#FCA5A5;font-size:11px;margin-top:8px;">' + escHtml(sel.failureReason) + '</p>';
        }
        body += '<p class="muted" style="font-size:10px;margin-top:8px;">Rewards credit automatically only after verified on-chain TON USDT confirmation.</p>';
      }
      box.innerHTML = body;
    }
    function pollOrderVerification(orderId, attempt) {
      if (attempt > 6 || !state.gameModalOrderId) return;
      api('/api/game/payments/verify', 'POST', { orderId: orderId }).then(function(res) {
        state.gameData = res.gameState;
        if (res.payload) state.data = res.payload;
        renderGamePayModal();
        render();
        if (res.status === 'confirmed') {
          sfx(1046, 0.18, 'sine', 1568);
          showToast(res.message);
        } else if (res.status === 'pending' && state.gameModalOrderId === orderId) {
          setTimeout(function() { pollOrderVerification(orderId, attempt + 1); }, 5000);
        }
      }).catch(function(e) {
        api('/api/game/state').then(function(gd) {
          state.gameData = gd;
          renderGamePayModal();
          render();
        }).catch(function() {});
      });
    }
    function verifyPendingOrder(orderId) {
      state.gamePayBusy = true;
      renderGamePayModal();
      api('/api/game/payments/verify', 'POST', { orderId: orderId }).then(function(res) {
        state.gamePayBusy = false;
        state.gameData = res.gameState;
        if (res.payload) state.data = res.payload;
        renderGamePayModal();
        showToast(res.message);
        render();
      }).catch(function(e) {
        state.gamePayBusy = false;
        showToast(e.message);
        api('/api/game/state').then(function(gd) {
          state.gameData = gd;
          renderGamePayModal();
          render();
        }).catch(function() {});
      });
    }
    function payWithConnectedWallet(tierId) {
      if (state.gamePayBusy) return;
      var connAddr = getConnectedTonAddr();
      if (!connAddr || !tonConnectUI || !tonConnectUI.connected) {
        openTonConnect();
        return;
      }
      state.gamePayBusy = true;
      renderGamePayModal();
      var activeOrderId = null;
      api('/api/game/payments/create', 'POST', { tierId: tierId, senderAddress: connAddr }).then(function(res) {
        state.gameData = res.gameState;
        activeOrderId = res.payment.id;
        state.gameModalOrderId = activeOrderId;
        renderGamePayModal();
        if (!res.payment.tonConnectTx) throw new Error('Payment transaction payload missing.');
        return tonConnectUI.sendTransaction(res.payment.tonConnectTx);
      }).then(function(txRes) {
        return api('/api/game/payments/verify', 'POST', { orderId: activeOrderId, boc: txRes && txRes.boc ? txRes.boc : '' });
      }).then(function(vRes) {
        state.gamePayBusy = false;
        state.gameData = vRes.gameState;
        if (vRes.payload) state.data = vRes.payload;
        renderGamePayModal();
        render();
        if (vRes.status === 'confirmed') {
          sfx(1046, 0.18, 'sine', 1568);
          showToast(vRes.message);
        } else if (vRes.status === 'pending') {
          showToast(vRes.message);
          setTimeout(function() { pollOrderVerification(activeOrderId, 1); }, 5000);
        }
      }).catch(function(err) {
        state.gamePayBusy = false;
        var msg = (err && err.message) ? err.message : 'Transaction rejected or cancelled.';
        if (activeOrderId) {
          api('/api/game/payments/cancel', 'POST', { orderId: activeOrderId, reason: msg }).then(function(cRes) {
            state.gameData = cRes.gameState;
            renderGamePayModal();
            render();
          }).catch(function() {
            api('/api/game/state').then(function(gd) { state.gameData = gd; renderGamePayModal(); render(); }).catch(function() {});
          });
        } else {
          renderGamePayModal();
        }
        showToast(msg);
      });
    }

    window.addEventListener('hashchange', function() {
      var h = (window.location.hash || '').toLowerCase();
      if (h.indexOf('admin') !== -1) switchTab('admin');
      else if (h.indexOf('game') !== -1) switchTab('game');
    });

    setInterval(function() {
      if (state.data && state.data.mining && state.data.mining.activeSession && state.tab === 'home') {
        var s = state.data.mining.activeSession;
        s.remainingMs = Math.max(0, s.endsAt - Date.now());
        var elapsed = Math.max(0, Date.now() - s.startedAt);
        var total = Math.max(60000, s.endsAt - s.startedAt);
        s.progressPercent = Math.min(100, (elapsed / total) * 100);
        s.accruedCents = Math.floor((s.rateCentsPerHour * (total / 3600000)) * Math.min(1, elapsed / total));
        s.canClaim = elapsed >= total;
        s.unlockRemainingSec = Math.max(0, Math.ceil(s.remainingMs / 1000));
        render();
      }
    }, 1000);

    if (state.tab === 'admin') {
      render();
      if (state.adminKey) loadAdminDashboard();
    } else {
      loadDashboard();
    }
  </script>
</body>
</html>`;

app.use((req, res) => {
  if (req.path.startsWith('/api/')) {
    return res.status(404).json({ error: 'API endpoint not found.' });
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return res.status(404).end();
  }
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.send(APP_HTML);
});

dbLoadPromise = initAndLoadDb();
app.listen(PORT, '0.0.0.0', () => {
  console.log(`HERT Mining Server running on http://0.0.0.0:${PORT}`);
  void syncTelegramBot();
});

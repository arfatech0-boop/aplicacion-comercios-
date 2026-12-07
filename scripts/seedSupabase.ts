import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import dotenv from 'dotenv';
import { SupabaseService } from '../src/services/supabaseService';
import { initialAppData } from '../src/data/mockData';

dotenv.config();

const DATA_FILE = path.join(process.cwd(), 'app-data.json');

function ensureHashedPassword(raw: string | undefined): string {
  const pwd = raw || '123456';
  if (pwd.startsWith('scrypt$') && pwd.split('$').length === 3) return pwd;
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(pwd, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

async function seedData() {
  console.log('🚀 Initiating Multi-Tenant Supabase Seeding Process...');

  if (!SupabaseService.isConfigured()) {
    console.error('❌ SUPABASE_URL and SUPABASE_KEY must be set in .env before seeding.');
    process.exit(1);
  }

  let appState = JSON.parse(JSON.stringify(initialAppData));
  if (fs.existsSync(DATA_FILE)) {
    const raw = fs.readFileSync(DATA_FILE, 'utf-8');
    appState = JSON.parse(raw);
    console.log('📄 Loaded state from local app-data.json');
  } else {
    console.log('📄 app-data.json not found, seeding initial multi-tenant demo data (with scrypt-hashed passwords)');
  }

  if (Array.isArray(appState.users)) {
    appState.users = appState.users.map((u: any) => ({
      ...u,
      password: ensureHashedPassword(u.password)
    }));
  }

  const res = await SupabaseService.syncAppState(appState);
  if (!res.ok) {
    console.error('❌ Seeding failed:', res.error);
    process.exit(1);
  }

  console.log('🎉 Multi-tenant seeding finished successfully!');
}

seedData();

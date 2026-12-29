# استقرار (Render)

## پیشنیاز

- مخزن `vortexgram` (PUBLIC) → هنگام اتصال Render بهآن، فقط envها را در Dashboard بگذارید، نه `.env` در مخزن.
- Postgres (ارائهشده توسط Render یا خارجی) و Cloudflare R2.
- دامنهٔ عمومی تعیینشده (`PUBLIC_ORIGIN`).

## فایلها

- `render.yaml` — سرویس docker، healthCheckPath `/`
- `Dockerfile` — ساخت ایمیج
- `.env.example` — الگوی متغیرها (بدون مقدار واقعی)

## متغیرهای لازم (Dashboard)

| کلید | مقدار نمونه | توضیح |
|---|---|---|
| `NODE_ENV` | `production` | از render.yaml |
| `PUBLIC_ORIGIN` | `https://vortexgram.onrender.com` | origins رسمی |
| `ALLOWED_ORIGINS` | همان | لیست origins |
| `TRUST_PROXY` | `1` | پشتproxy |
| `DATABASE_URL` | `postgres://...` | الزامی؛在没有آن سرور exit 1 میدهد |
| `R2_ACCOUNT_ID` | `xxxx` | الزامی |
| `R2_ACCESS_KEY_ID` | `REPLACE_ME` | الزامی |
| `R2_SECRET_ACCESS_KEY` | `REPLACE_ME` | الزامی |
| `R2_BUCKET` | `vortexgram-media` | الزامی |
| `R2_PUBLIC_BASE` | `https://pub-xxx.r2.dev` | اختیاری؛ فقط اطلاعاتی — مدیا هرگز با URL عمومی سرو نمی‌شود |
| `PUBLIC_MEDIA_BASE` | `https://media.example.com` | اختیاری؛ alias اطلاعاتی برای `R2_PUBLIC_BASE` |
| `VX_UPLOAD_CHUNK_MB` | `6` | اختیاری؛ اندازهٔ chunk آپلود چندبخشی (۵ تا ۸ مگابایت) |
| `VX_SIGNED_URL_TTL_SEC` | `120` | اختیاری؛ عمر لینک دانلود امضاشده (ثانیه) |
| `VX_PRESIGN_TTL_SEC` | `900` | اختیاری؛ عمر URL امضاشدهٔ آپلود (ثانیه) |
| `MEDIA_SIGN_SECRET` | `random-secret` | اختیاری؛ secret امضای لینک در حالت local (پیش‌فرض `SESSION_SECRET`) |

## گامها

1. Render → New → Blueprint → مخزن راانتخاب کنید تا `render.yaml` خوانده شود.
2. Environment Group بسازید و secretها را وارد کنید (`sync: false`).
3. Postgres بسازید و `DATABASE_URL` را ست کنید.
4. R2 bucket بسازید و چهار متغیر را ست کنید.
5. Deploy. لاگها بایستی شامل `[storage] media store: Cloudflare R2...` باشند.
6. (اختیاری) برای انتقال فایل‌های قدیمی `public/uploads` به R2 (پیش‌فرض dry-run و idempotent):
   ```bash
   node scripts/migrate-uploads-to-r2.js --db-file data/db.json
   node scripts/migrate-uploads-to-r2.js --apply --db-file data/db.json
   node scripts/migrate-uploads-to-r2.js --apply --db-file data/db.json --cleanup-orphans --grace-hours 24
   ```
   مدیا خصوصی است: کلاینت با presigned URL مستقیم (تک‌بخشی یا چندبخشی ۵–۸ مگابایتی با resume/cancel/progress) آپلود می‌کند و دانلود فقط از طریق `/uploads` با احراز هویت + عضویت چت یا لینک کوتاه‌عمر `/api/media/sign` انجام می‌شود. `status:"ok"` در health یعنی اتصال R2 تأیید شده (`mediaStorageVerified:true`, `durableMedia:true`).

## پذیرش (health)

```bash
curl https://<your-app>/api/health
```

باید شامل: `status:"ok"`, `durableMedia:true`, `commit`, `builtAt`, `swVersion`.
اگر `status:"degraded"` دیدید یعنی `ALLOW_EPHEMERAL=1` بدون ذخیرهساز پایدار است —. نباید از آن بهعنوان production استفاده شود.

## عیبیابی استقرار

- `FATAL: Missing required env vars in production` → `PUBLIC_ORIGIN`/`ALLOWED_ORIGINS` تنظیم نشده.
- `FATAL: production without durable storage` → `DATABASE_URL` یا R2 ناقص است.
- `/api/health` قدیمی → SW cache؛ [`docs/troubleshooting.md`](troubleshooting.md).

پشتیبان: [`docs/backup.md`](backup.md). امنیت: [`docs/security.md`](security.md).

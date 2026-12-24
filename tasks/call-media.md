# پخش موسیقی/فیلم در گفتگوی صوتی VIP (مرحله ۴)

> محدوده: پلیر شیشه‌ای داخل تماس صوتی VIP با پلی‌لیست شخصی، پخش/توقف/بعدی/قبلی،
> کنترل صدای مستقل از تماس، انتخاب مخاطب پخش (همه / افراد خاص / فقط خودم)،
> پخش ویدیو همگام‌شده شبیه لایو برای VIP، هشدار مالکیت/کپی‌رایت هنگام آپلود،
> و محدودیت به فایل‌های آپلودی خود کاربر یا محتوای دارای مجوز. بدون وابستگی
> جدید، CSP دست‌نخورده، `/uploads` همچنان auth-gated.

## Backend (`server.js`)

- ذخیره‌سازی: `callMedia: []` در `DEFAULT_DB`/`normalizeGroups` برای کتابخانهٔ
  هر کاربر (`item = { id, owner, title, kind, mime, size, url, license, created }`).
- مجوزها: آپلود فقط با `license` یکی از `own|licensed` و تیک تأیید `licenseConfirm`.
  مالکیت/کپی‌رایت در پاسخ ذخیره و در UI نمایش داده می‌شود. حذف/تغییر فقط توسط
  مالک فایل مجاز است.
- آپلود: `multer` در حافظه/دیسک با سقف حجم، فیلتر MIME/پسوند صوتی-ویدیویی،
  بررسی magic bytes (WAV/OGG/MP3/FLAC/M4A/WebM/MP4)، ذخیره از طریق `durableUpload`
  (R2 یا `public/uploads`). حذف آیتم فایل لوکال را هم پاک می‌کند.
- Endpointها (همه `auth`):
  - `GET /api/call-media` — کتابخانهٔ کاربر + `vip` و `url`.
  - `POST /api/call-media` — آپلود `multipart` با فیلدهای `title, license, licenseConfirm`.
  - `DELETE /api/call-media/:id` — حذف مالک؛ اگر در حال پخش مشترک است `stop` ارسال می‌شود.
  - `GET /api/call-media/state?room=...` — وضعیت فعلی پخش اتاق + `participants`.
- WS `call:media`: فقط کاربر VIP و عضو اتاق می‌تواند `load/play/pause/seek/audience/stop`
  بفرستد؛ شنوندهٔ غیرمجاز/غیر VIP پیام `call:media-error` می‌گیرد. وضعیت هر اتاق در
  `callMediaStates` (حافظه، TTL 6h) با `audience: all|selected|self`،
  `audienceUsers`، `itemId`، `playing`، `position`، `serverAt` نگه داشته می‌شود.
  `self` هیچ relay ندارد؛ `selected` فقط به افراد انتخاب‌شده (به‌جز خود پخش‌کننده)
  ارسال می‌شود؛ `stop` شنوندگان را پاک می‌کند.
- پخش ویدیو همگام: همان کانال `call:media` با `kind:'video'`؛ سرور موقعیت زمانی را
  نگه می‌دارد و کلاینت‌ها با `serverAt`/زمان محلی همگام می‌شوند.

## Frontend

- `public/call-media.js` (`window.VXCallMedia = { open, close, onSignal, debugState }`):
  - در `app.js` از `callSetActive` (باز شدن تماس) و `endCall` (بستن) و
    `handleWSCall`/`handleWS` برای `call:media` و `call:media-error` صدا زده می‌شود.
  - پلیر داخل `.call-active-card` بعد از `.call-actions` مانت می‌شود؛
    `#call-active.call-overlay` عمودی اسکرول‌پذیر است تا در موبایل ۳۹۰ سرریز نداشته باشد.
  - فرم آپلود با هشدار صریح «کپی‌رایت و مالکیت» + چک‌باکس تأیید اجباری؛ دکمهٔ
    ارسال تا انتخاب فایل و تأیید غیرفعال است؛ وضعیت `loading/error/empty/offline`.
  - پخش صوتی با Web Audio (GainNode) برای کنترل صدای مستقل از گفتگو (ذخیره در
    `localStorage: vx_call_media_volume`)، نوار پیشرفت، play/pause/next/prev،
    نمایش «پخش همگام از طرف …» برای دریافت ریموت و نشان «همگام» برای ویدیوی ریموت.
  - انتخاب مخاطب `all|selected|self`: پنل افراد برای `selected` با `data-cm-person`؛
    در حالت `self` پخش فقط محلی است و تغییری به اتاق نمی‌رود.
  - دریافت سیگنال `stop` وضعیت ریموت را پاک می‌کند؛ شروع دوباره پس از `self` با
    ارسال `load` کامل (موقعیت واقعی) همگام‌سازی شنونده را برقرار می‌کند.
  - همهٔ متن‌های کاربر با `textContent` درج می‌شوند؛ آیکون‌ها از `icons.js` موجود؛
    دکمه‌ها `aria-label`/`aria-pressed`/`aria-expanded` و هدف لمسی ≥44px دارند.
- `public/tg/call-media.css`: فقط توکن‌های `var(--tg-*)`/`var(--tg-lg-*)`، شیشه‌ای
  (`backdrop-filter: blur(22px)`، لبهٔ روشن، سایهٔ `--tg-glass-shadow`)، دارک/لایت،
  RTL کامل، هاور/پرس `scale(.96)`، فوکوس قابل‌مشاهده، `prefers-reduced-motion`،
  اصلاح استایل اسلایدرهای range و مدیا کوئری‌های 420px.
- `index.html`: `tg/call-media.css?v=1`, `app.js?v=323`, `call-media.js?v=1`.
- `sw.js`: `CACHE = 'vortex-v485'` و افزودن assetهای جدید به `SHELL`.

## تست‌ها

- `tests/call-media.test.js` (در `npm test`): گیت VIP با `PREMIUM_FOR_ALL=false`،
  آپلود/مجوز/مالکیت/MIME/magic، لیست و حذف فقط مالک، state/participants،
  relay وب‌سوکت، audience `all/selected/self`، خطای listener/non-VIP و `stop`.
- Playwright (روز/شب × 390/532/768، با WebM واقعی ساخته‌شده در Chromium):
  - mount پلیر، `data-vip`, بلور/RTL/سایه/رادیوس، empty/loading/error، بدون سرریز
    افقی و بدون عنصر خارج از viewport.
  - هشدار کپی‌رایت/مالکیت، قفل دکمهٔ ارسال تا فایل + تأیید، آپلود صوتی و ویدیو،
    پلی‌لیست ۲ آیتمی، meta نوع/مجوز.
  - پخش صوتی و ویدیو، نوار پیشرفت، ولوم مستقل ۳۰٪ (بدون اثر روی اسپیکر تماس)،
    pause/resume، next/prev، آیکون play/pause.
  - مخاطب all/selected/self، سیگنال ریموت صوتی/ویدیویی + stop، collapse/expand،
    حذف، فوکوس قابل‌مشاهده، اهداف لمسی ≥44px، reduced-motion.
  - همگام‌سازی دو کاربرهٔ واقعی (t1/t2): پخش/pause/seek/play با drift < 1.8s،
    `selected` و `self` و بازگشت به `all`.
  - حالت قفل non-VIP: `.vx-cm-locked`، مخفی بودن بدنهٔ VIP، متن VIP، بدون سرریز.

## یادداشت‌های پیاده‌سازی

- routeهای `/api/call-media*` بعد از تعریف `upload` قرار گرفتند تا در زمان لود
  ماژول به `upload` تعریف‌نشده ارجاع ندهند.
- در `pause` سرور موقعیت ارسالی کلاینت (`position`) را ترجیح می‌دهد تا همگام‌سازی
  دقیق‌تر باشد.
- `savedVolume` مقدار `0` را هم معتبر می‌داند (قبلاً `Number(null)` باعث fallback می‌شد).
- OTP test mode و CSP و `/uploads` auth-gated بدون تغییر حفظ شدند.

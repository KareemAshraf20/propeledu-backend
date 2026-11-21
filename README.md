# PropelEdu Backend

Backend مستقل بـ Node.js/Express يحل محل خدمات Base44 الخلفية بالكامل
(المصادقة، قاعدة البيانات، تخزين الملفات، ودوال الذكاء الاصطناعي الإحدى عشرة).

## البنية

```
src/
  config.js                        إعدادات مركزية من متغيرات البيئة
  db.js                             اتصال PostgreSQL (pg Pool)
  app.js                            تجميع Express (middleware + مسارات)
  server.js                         نقطة التشغيل
  middleware/
    auth.js                         التحقق من Firebase ID token + تزويد المستخدم تلقائياً
    errorHandler.js                 معالجة أخطاء مركزية
  routes/
    auth.routes.js                  GET /api/auth/me
    studentProfiles.routes.js       ملفات الطلاب + التقدم + التسجيلات
    wordReferences.routes.js        الكلمات المرجعية (قراءة عامة)
    uploads.routes.js               رفع ملفات عام (بديل base44 UploadFile)
    admin.routes.js                 لوحة المشرف
    ai.routes.js                    الدوال الـ 11 (chat, evaluate-speech, tts, ...)
  services/
    firebaseAdmin.js                التحقق من tokens
    storage.service.js              رفع الملفات إلى Cloud Storage
    openai.service.js               chat / whisper / tts
    googleAI.service.js             gemini / speech-to-text / text-to-speech
    pronunciationScoring.service.js منطق تقييم النطق الكامل (منقول من evaluateSpeechWhisper)
    audioCache.service.js           جدول التخزين المؤقت للصوت
  utils/
    AppError.js, asyncHandler.js, ownership.js

test/
  integration.test.mjs              اختبار تكاملي حقيقي (15 حالة) ضد schema فعلي
  shims/                            بدائل اختبار فقط لـ pg و firebase-admin (لا تُستخدم إطلاقاً في الإنتاج)
  fixtures/propeledu_schema.sql     نسخة من مخطط قاعدة البيانات لتحميلها في اختبارات pg-mem
```

## التشغيل محلياً

```bash
npm install
cp .env.example .env
# عدّل .env بالقيم الحقيقية (انظر القسم التالي)

# نفّذ مخطط قاعدة البيانات أولاً إن لم يكن منفذاً بعد
psql "$DATABASE_URL" -f test/fixtures/propeledu_schema.sql

npm run dev     # يعيد التشغيل تلقائياً عند أي تعديل
```

الخادم يعمل افتراضياً على `http://localhost:8080`. تحقق سريع: `curl localhost:8080/health`

## متغيرات البيئة المطلوبة

| المتغير | الوصف |
|---|---|
| `DATABASE_URL` | سلسلة اتصال PostgreSQL |
| `FIREBASE_PROJECT_ID` | معرّف مشروع Firebase المستخدم للمصادقة |
| `GOOGLE_APPLICATION_CREDENTIALS` | مسار ملف مفتاح حساب الخدمة (محلياً فقط؛ على Cloud Run استخدم service account مرفق بدلاً منه) |
| `OPENAI_API_KEY` | لدوال GPT / Whisper / TTS |
| `GOOGLE_API_KEY` | لدوال Gemini / Speech-to-Text / Text-to-Speech |
| `GCS_BUCKET_NAME` | اسم Bucket لتخزين الملفات الصوتية |
| `CORS_ORIGINS` | نطاقات الفرونت إند المسموح لها (مفصولة بفواصل) |
| `BOOTSTRAP_ADMIN_EMAILS` | بريد أول حساب مشرف (لمرة واحدة عند التأسيس) |

راجع `.env.example` للقائمة الكاملة مع الشرح.

## الاختبار

```bash
npm test
```

يشغّل 15 اختبار تكامل حقيقي (وليس وهمياً) عبر Express الفعلي، ضد نسخة PostgreSQL
في الذاكرة محمَّلة بنفس مخطط قاعدة البيانات الحقيقي (`test/fixtures/propeledu_schema.sql`) —
يغطي: المصادقة، فحص الملكية (403 عند محاولة مستخدم الوصول لبيانات مستخدم آخر)، إنشاء/تعديل
ملفات الطلاب والتقدم والتسجيلات، رفض التحقق (400) للبيانات غير الصالحة، وصلاحيات المشرف.

لا يحتاج تشغيل هذا الاختبار أي قاعدة بيانات أو مفاتيح API حقيقية — يعمل بمعزل تام
عبر آلية `imports` الشرطية في `package.json` (`node --conditions=test`)، وهذه الآلية
لا تُفعَّل إطلاقاً في بيئة الإنتاج العادية (`npm start`).

> ملاحظة: نقاط `/api/ai/*` (التي تستدعي OpenAI/Google فعلياً) غير مغطاة بهذا
> الاختبار لأنها تحتاج مفاتيح API ومهام شبكة خارجية حقيقية — تم نقل منطقها
> بدقة من دوال Base44 الأصلية العاملة، مع تكييف ميكانيكي فقط (Deno → Node،
> `base44.asServiceRole` → استعلامات SQL مباشرة).

## النشر على Google Cloud Run

```bash
# 1) بناء الصورة ورفعها
gcloud builds submit --tag gcr.io/PROJECT_ID/propeledu-backend

# 2) إنشاء الأسرار في Secret Manager (مرة واحدة)
echo -n "sk-..." | gcloud secrets create openai-api-key --data-file=-
echo -n "AIza..." | gcloud secrets create google-api-key --data-file=-

# 3) النشر
gcloud run deploy propeledu-backend \
  --image gcr.io/PROJECT_ID/propeledu-backend \
  --platform managed \
  --region me-central1 \
  --allow-unauthenticated \
  --service-account propeledu-backend@PROJECT_ID.iam.gserviceaccount.com \
  --add-cloudsql-instances PROJECT_ID:REGION:INSTANCE_NAME \
  --set-env-vars "NODE_ENV=production,FIREBASE_PROJECT_ID=...,GCS_BUCKET_NAME=..." \
  --set-secrets "OPENAI_API_KEY=openai-api-key:latest,GOOGLE_API_KEY=google-api-key:latest" \
  --set-env-vars "DATABASE_URL=postgres://user:pass@/dbname?host=/cloudsql/PROJECT_ID:REGION:INSTANCE_NAME"
```

نقاط مهمة:
- **لا تضع** `GOOGLE_APPLICATION_CREDENTIALS` على Cloud Run؛ اربط service account
  مباشرة بالـ revision (`--service-account`) وسيُستخدم تلقائياً لكل من Firebase
  Admin و Cloud Storage.
- امنح الـ service account صلاحيات: `roles/storage.objectAdmin` (على الـ bucket)،
  `roles/cloudsql.client`، و `roles/firebaseauth.admin`.
- استخدم [Cloud SQL Auth Proxy](https://cloud.google.com/sql/docs/postgres/connect-auth-proxy)
  محلياً عند التطوير للاتصال بنفس قاعدة بيانات الإنتاج بأمان.

## ربط الفرونت إند (الخطوة التالية)

الفرونت إند الحالي يستدعي `@base44/sdk` مباشرة في 32 ملفاً (`base44.auth.me()`,
`base44.entities.X.filter()`, `base44.functions.xxx()`). أقرب طريق لتقليل حجم
التعديل هو استبدال `src/api/base44Client.js` في الفرونت إند بطبقة عميل خفيفة
تُحاكي نفس الأسماء لكن تستدعي هذه الـ API بدل Base44 SDK — يمكنني بناء تلك الطبقة
كخطوة تالية إن رغبتم.

## قيد معروف: تخزين audio_cache "مضروب" لدورين مختلفين

جدول `audio_cache` يُستخدم من endpoint واحد بمفتاح خام (`play-word`) ومن endpoint
آخر بمفتاح مُسبوق بـ `__v5gpt__` (`text-to-speech-openai`) — هذا يطابق سلوك Base44
الأصلي تماماً (كانا يستخدمان نفس الجدول بمفاتيح مختلفة لتفادي تعارض الصوت بين
Google TTS و OpenAI TTS لنفس الكلمة). إن رغبتم بفصلهما لجدولين منفصلين لاحقاً،
هذا تحسين بسيط لا يكسر أي بيانات موجودة.

# X-space

Приватний сімейний календар для двох батьків: хто зранку відвозить дитину до школи, а хто ввечері забирає. React SPA працює напряму із Supabase, окремого API-сервера немає. Налаштування, Google-вхід і деплой описані в `README.md`.

Цей файл ведемо українською.

## Команди

- `npm run local` — підняти бекенд у Docker, застосувати міграції, створити тестові акаунти й запустити Vite на http://127.0.0.1:5173.
- `npm run dev` — лише Vite, коли бекенд уже працює.
- `npm test` — усі тести (`node --test`).
- `node --test tests/schedule.test.ts` — один файл тестів.
- `npm run build` — перевірка типів і збірка. `tsconfig.json` охоплює лише `src`, тому типи в `tests` не перевіряються.
- `docker compose --env-file .xspace-local.env stop` — зупинити бекенд зі збереженням даних.
- `npm run deploy` — публікація в хмару.

## Фронтенд

- `src/main.tsx` — `App`, `Login`, `Dashboard`.
- `src/schedule.ts` — розрахунок графіка. Чисті функції без React і мережі.
- `src/api.ts` — клієнт Supabase, завантаження календаря, зміна графіка.
- `src/calendar-editing.tsx`, `src/calendar-comments.tsx`, `src/notifications.tsx`, `src/app-update.tsx` — окремі фічі. Коментарі та сповіщення викликають Supabase самі, повз `api.ts`.
- Роутера й state-бібліотеки немає. День відкритих коментарів зберігається в URL: `?comments=YYYY-MM-DD`.
- Дані оновлюються опитуванням раз на 15 секунд і при поверненні до вікна. Realtime не використовується.
- Локальні імпорти пишемо з розширенням: `./schedule.ts`. Без нього не працюють тести в Node.

## Бекенд

- Бізнес-правила живуть у SQL-функціях у `supabase/migrations`.
- Клієнт має лише `select` на таблиці, доступ обмежує RLS через `xspace_private.is_member`. Усі зміни йдуть через RPC-функції `security definer` із `set search_path = ''`.
- `security definer` обходить RLS, тому кожна функція, що змінює дані, сама перевіряє права користувача. Для нової функції треба явно зробити `revoke` від `public, anon` і `grant execute` потрібній ролі.
- У `calendar_comments` і `family_members` права на читання видані на окремі колонки. Для нової колонки потрібен свій `grant select (...)`.
- Схема `xspace_private` не відкрита через API. Там пристрої, черга й ключі сповіщень.
- Тексти помилок у `raise exception` бачить користувач, тому вони українською.

## Правила графіка

- Батьки позначені числами: `1` — тато, `2` — мама.
- Базовий двотижневий цикл обчислюється від `families.first_friday`. Передачі відбуваються в понеділок, середу та п’ятницю.
- У `calendar_day_overrides` зберігаються лише відмінності від базового циклу, в `calendar_edits` — історія змін.
- Базовий цикл рахується у двох місцях: `src/schedule.ts` для показу та `xspace_private.baseline_day` для збереження й нагадувань. Змінювати їх треба разом.
- «Сьогодні» та час нагадувань рахуються за `Europe/Kyiv`.
- `proposals` і `schedule_overrides` лишилися від старої схеми з погодженням змін. Нових записів туди застосунок не додає, але старі винятки досі впливають на графік.

## Міграції

- Застосовані міграції не редагуємо, додаємо нову.
- Нову міграцію треба також додати до `scripts/setup-local.mjs` через `applyMigration` разом із запитом, який перевіряє, чи її вже застосовано. Інакше локальна база її не отримає.

## Сповіщення

- Тригери на `calendar_edits` і `calendar_comments` додають записи в `xspace_private.push_deliveries`.
- Раз на хвилину Supabase Cron викликає Edge Function `send-push`. Вона забирає чергу через `claim_push_deliveries` і записує результат через `finish_push_deliveries`.
- Шкільні нагадування додає в чергу `queue_school_reminders`, її викликає `claim_push_deliveries`.
- Новий вид сповіщення треба додати в обмеження `push_deliveries_kind_check` і в `messages` у `supabase/functions/send-push/delivery.js`.
- У локальному Docker немає ні Cron, ні Edge Functions, тому черга там не розсилається.

## Env-файли

- `.xspace-local.env` — локальні секрети, його створює `npm run prepare:local`.
- `.env.local` перезаписує `npm run setup:local`, вручну його не редагуємо.
- `.env.production.local` — адреса хмарного Supabase і публічний ключ для деплою.
- Змінні з префіксом `VITE_` потрапляють у браузер, секретів там бути не може.

# Sixmo Agent Tool

TypeScript-проект для автоматического прохождения тестовой многошаговой формы на `https://sixmo.ru/` с помощью Playwright.

Решение оформлено так, чтобы его можно было использовать как:

- `tool/skill` для агента через OpenAI function calling;
- HTTP-инструмент через endpoint `POST /tools/fill_sixmo_form`.

## Что реализовано

- автоматическое прохождение формы от начала до конца;
- поддержка загрузки файла на нужном шаге;
- работа с многошаговым интерфейсом;
- устойчивость к нестабильному DOM и изменению порядка полей;
- ожидание по состоянию страницы и исчезновению loader, а не по фиксированным тайм-аутам;
- извлечение итогового идентификатора через regex;
- возврат результата в формате:

```json
{
  "success": true,
  "id": "064A6C034C01"
}
```

## Архитектура

Проект построен по схеме:

`agent -> tool -> service -> browser`

Структура:

```text
src/
  tools/sixmo.tool.ts
  services/sixmo.service.ts
  agent/toolRunner.ts
  agent/agent.ts
  mcp/server.ts
  utils/logger.ts
  utils/retry.ts
  index.ts

test/
  run.ts
```

## Технические особенности

- TypeScript `strict`
- Playwright с семантическими селекторами (`getByLabel`, `getByRole`)
- fallback для нестабильных кнопок и dropdown
- загрузка файла через `input[type=file]` или `filechooser`
- retry-механизм для критических действий
- логирование в файл
- сохранение скриншотов по шагам и при ошибках
- запись видео Playwright-сессии
- Express-сервер для вызова инструмента по HTTP
- OpenAI API для агентного режима

## Ограничения входного файла

Сайт принимает только:

- `.txt`
- `.md`
- `.json`

Дополнительно в сервисе есть ранняя валидация:

- размер файла должен быть не больше `50 KB`

## Требования

- Node.js `20+`
- установленный браузер для Playwright
- `OPENAI_API_KEY` для режима агента

## Установка

```bash
npm install
npx playwright install chromium
```

## Переменные окружения

- `OPENAI_API_KEY` — обязателен для режима `agent`
- `SIXMO_BASE_URL` — по умолчанию `https://sixmo.ru/`
- `SIXMO_HEADLESS` — по умолчанию `true`
- `PORT` — порт HTTP-сервера, по умолчанию `3000`

## Локальный запуск

### 1. Прямой запуск сервиса

```bash
npm run dev -- --file ./test.txt
```

### 2. Запуск собранной версии

```bash
npm run build
node dist/src/index.js --file ./test.txt
```

### 3. Агентный режим

```bash
npm run dev -- --mode agent --file ./test.txt
```

### 4. Test harness

```bash
npm run test:run -- --file ./test.txt
```

## HTTP API

### POST `/tools/fill_sixmo_form`

Пример запроса:

```json
{
  "file_path": "./test.txt"
}
```

Пример ответа:

```json
{
  "success": true,
  "id": "064A6C034C01"
}
```

## Использование как tool/skill

Описание инструмента находится в `src/tools/sixmo.tool.ts`.

Имя инструмента:

```text
fill_sixmo_form
```

Входные данные:

```json
{
  "file_path": "./test.txt"
}
```

Агент в `src/agent/agent.ts` использует OpenAI function calling и вызывает этот инструмент автоматически, когда получает задачу на прохождение формы Sixmo.

## Docker

Сборка Docker-образа:

```bash
docker build -t sixmo-agent-tool .
```

Запуск контейнера:

```bash
docker run --rm -p 3000:3000 sixmo-agent-tool
```

## Что сохраняется во время работы

Во время выполнения сервис создает:

- `logs/` — логи выполнения;
- `artifacts/screenshots/` — скриншоты шагов;
- `artifacts/videos/` — видео Playwright-сессий.

Эти директории являются runtime-артефактами и не должны попадать в GitHub-репозиторий.

## Результат проверки

Проект был успешно прогнан на тестовой форме `sixmo.ru` с файлом `test.txt` и вернул итоговый идентификатор:

```json
{
  "success": true,
  "id": "064A6C034C01"
}
```

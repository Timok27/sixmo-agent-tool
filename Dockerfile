FROM node:20-bookworm-slim

WORKDIR /app

COPY package.json tsconfig.json ./
RUN npm install

COPY src ./src
COPY test ./test
COPY README.md ./

RUN npx playwright install --with-deps chromium
RUN npm run build

ENV NODE_ENV=production
ENV PORT=3000

EXPOSE 3000

CMD ["node", "dist/src/mcp/server.js"]

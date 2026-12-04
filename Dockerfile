FROM mcr.microsoft.com/playwright:v1.65.2-noble
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY lib.js ai.js server.js page.html shopping-rules.md ./
ENV NODE_ENV=production PORT=3000
EXPOSE 3000
CMD ["node", "server.js"]

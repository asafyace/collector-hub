FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY web ./web
COPY catalog ./catalog
USER node
EXPOSE 8080
CMD ["node", "src/server.ts"]

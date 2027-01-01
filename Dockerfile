FROM node:22-bookworm-slim AS build
WORKDIR /opt/lucid
COPY package*.json .npmrc ./
RUN npm ci
COPY . .
RUN npm run build \
  && node --test tests/domain.test.cjs tests/checker.test.cjs \
  && npm prune --omit=dev
FROM node:22-bookworm-slim
WORKDIR /opt/lucid
ENV NODE_ENV=production HOST=0.0.0.0
# The service never runs npm; removing it also removes CVE-2026-137199.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /opt/yarn-* \
  && rm -f /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg
COPY --from=build /opt/lucid/node_modules node_modules
COPY --from=build /opt/lucid/dist dist
COPY --from=build /opt/lucid/public public
COPY package.json ./
COPY data data
USER node
EXPOSE 3000
CMD ["node", "dist/main.js"]

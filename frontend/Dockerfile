# Web-Oberfläche bauen und mit nginx ausliefern (nginx leitet außerdem /_matrix an Synapse und /api an das Backend).
FROM node:24-alpine AS build
WORKDIR /src
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build

FROM nginx:stable-alpine
COPY --from=build /src/dist /usr/share/nginx/html
EXPOSE 80 443

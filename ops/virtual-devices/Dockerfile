# One image for every virtual device; the manifest it boots from decides what it is.
FROM python:3.12-alpine

RUN addgroup -S vdev && adduser -S -G vdev -h /opt/vdev vdev \
 && mkdir -p /data && chown vdev:vdev /data

WORKDIR /opt/vdev
COPY vdev ./vdev
COPY manifests ./manifests
COPY tools ./tools

USER vdev
ENV PYTHONUNBUFFERED=1 DATA_DIR=/data
EXPOSE 502 8080
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:8080/health || exit 1
ENTRYPOINT ["python", "-m", "vdev", "run"]

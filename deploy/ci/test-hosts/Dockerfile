ARG BASE_IMAGE
FROM ${BASE_IMAGE}

ARG DEBIAN_FRONTEND=noninteractive
RUN apt-get update \
    && apt-get install -y --no-install-recommends nodejs passwd python3 systemd util-linux \
    && rm -rf /var/lib/apt/lists/*

COPY transient-manifest.py /usr/local/lib/stage0-transient.py
COPY runuser-descriptors.mjs /usr/local/lib/stage0-runuser.mjs
COPY guest_state.py /usr/local/lib/stage0-host-state.py
RUN useradd --system --no-create-home --shell /usr/sbin/nologin latex-renderer \
    && /usr/bin/python3 -I -B -S /usr/local/lib/stage0-host-state.py install \
    && systemctl --root=/ enable stage0-record.service

ENV container=docker
STOPSIGNAL SIGRTMIN+4
CMD ["/lib/systemd/systemd", "--unit=multi-user.target"]

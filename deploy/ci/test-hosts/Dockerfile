ARG BASE_IMAGE
FROM ${BASE_IMAGE}

ARG DEBIAN_FRONTEND=noninteractive
RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 systemd \
    && rm -rf /var/lib/apt/lists/*

COPY guest_state.py /usr/local/lib/stage0-host-state.py
RUN python3 /usr/local/lib/stage0-host-state.py install \
    && systemctl --root=/ enable stage0-record.service

ENV container=docker
STOPSIGNAL SIGRTMIN+4
CMD ["/lib/systemd/systemd", "--unit=multi-user.target"]

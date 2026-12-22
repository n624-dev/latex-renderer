ARG BASE_IMAGE
FROM ${BASE_IMAGE}

ARG TRANSITION=no
ARG DEBIAN_FRONTEND=noninteractive
RUN apt-get update \
    && apt-get install -y --no-install-recommends nodejs passwd python3 systemd util-linux \
    && if [ "$TRANSITION" = yes ]; then \
        set -e; \
        apt-get install -y --no-install-recommends ca-certificates curl dbus-user-session git sudo systemd-sysv libatomic1 iptables kmod procps; \
        useradd --create-home --shell /bin/bash runner; \
        touch /etc/environment; \
        rm -f /usr/sbin/policy-rc.d; \
    fi \
    && rm -rf /var/lib/apt/lists/*

COPY transient-manifest.py /usr/local/lib/stage0-transient.py
COPY runuser-descriptors.mjs /usr/local/lib/stage0-runuser.mjs
COPY guest_state.py /usr/local/lib/stage0-host-state.py
RUN if [ "$TRANSITION" = no ]; then useradd --system --no-create-home --shell /usr/sbin/nologin latex-renderer; fi \
    && /usr/bin/python3 -I -B -S /usr/local/lib/stage0-host-state.py install \
    && systemctl --root=/ enable stage0-record.service

ENV container=docker
STOPSIGNAL SIGRTMIN+4
# systemd shares the root mount only outside containers. Services need it to
# receive credentials that are mounted while they start.
CMD ["/bin/sh", "-c", "mount --make-rshared / && exec /lib/systemd/systemd --unit=multi-user.target"]

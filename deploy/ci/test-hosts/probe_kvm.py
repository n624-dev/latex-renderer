#!/usr/bin/python3 -IBS
import argparse
import fcntl
import os
import platform


KVM_GET_API_VERSION = 0xAE00
KVM_CREATE_VM = 0xAE01
KVM_API_VERSION = 12


def main(argv=None):
    parser = argparse.ArgumentParser(description="Check KVM availability on the test host.")
    parser.add_argument("--require", action="store_true", help="fail if KVM is unavailable")
    args = parser.parse_args(argv)
    arch = platform.machine()
    try:
        with open("/dev/kvm", "r+b", buffering=0) as device:
            version = fcntl.ioctl(device, KVM_GET_API_VERSION)
            if version != KVM_API_VERSION:
                raise ValueError(f"unexpected KVM API version {version}")
            os.close(fcntl.ioctl(device, KVM_CREATE_VM, 0))
    except FileNotFoundError:
        reason = "/dev/kvm is missing"
    except OSError as error:
        reason = f"/dev/kvm could not be used ({error.strerror})"
    except ValueError as error:
        reason = str(error)
    else:
        print(f"KVM available ({arch}): /dev/kvm created a VM successfully.")
        return 0

    print(f"KVM unavailable ({arch}): {reason}.")
    return int(args.require)


if __name__ == "__main__":
    raise SystemExit(main())

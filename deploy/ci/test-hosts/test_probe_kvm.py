import contextlib
import io
import unittest
from unittest.mock import call, mock_open, patch

import probe_kvm


class KvmProbeTest(unittest.TestCase):
    def probe(self, *args):
        summary = io.StringIO()
        with contextlib.redirect_stdout(summary):
            status = probe_kvm.main(args)
        return status, summary.getvalue()

    def test_missing_device_is_reported_and_only_required_for_the_vm(self):
        with patch("builtins.open", side_effect=FileNotFoundError):
            for args, expected in (((), 0), (("--require",), 1)):
                with self.subTest(args=args):
                    status, summary = self.probe(*args)
                    self.assertEqual(status, expected)
                    self.assertIn("/dev/kvm is missing", summary)

    def test_vm_requires_a_usable_device(self):
        with patch("builtins.open", mock_open()), patch(
            "fcntl.ioctl", side_effect=[12, PermissionError(13, "Permission denied")]
        ):
            status, summary = self.probe("--require")
        self.assertEqual(status, 1)
        self.assertIn("/dev/kvm could not be used", summary)

    def test_reports_availability_after_creating_and_closing_a_vm(self):
        device = mock_open()
        with patch("builtins.open", device), patch(
            "fcntl.ioctl", side_effect=[12, 42]
        ) as ioctl, patch("os.close") as close:
            status, summary = self.probe("--require")
        self.assertEqual(status, 0)
        self.assertIn("KVM available", summary)
        self.assertEqual(ioctl.call_args_list, [
            call(device(), probe_kvm.KVM_GET_API_VERSION),
            call(device(), probe_kvm.KVM_CREATE_VM, 0),
        ])
        close.assert_called_once_with(42)

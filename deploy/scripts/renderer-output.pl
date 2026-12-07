use strict;
use warnings;
use Fcntl qw(O_RDONLY O_NOFOLLOW O_NONBLOCK O_DIRECTORY S_ISDIR S_ISREG);
use File::Find;

# Each record has a type byte, a big-endian path length and file size, then
# the relative path and file bytes. A zero record marks a complete stream.
binmode STDOUT;
$SIG{__WARN__} = sub { die @_ };
my ($output, $mode) = @ARGV;
$mode //= 'tmpfs';
chdir($output) or die "Cannot enter renderer output: $!";

sub cleanup_entries {
    # Disk workspaces belong to the Worker account and grant the renderer
    # access only through POSIX ACLs. Mode-bit file tests ignore those ACLs,
    # and the renderer cannot chmod a directory it does not own.
    use filetest 'access';
    my $handle;
    if (!(-w '.' && -x '.' && opendir($handle, '.'))) {
        chmod(0700, '.') && opendir($handle, '.')
            or die "Cannot open renderer output for cleanup: $!";
    }
    my @entries = grep { $_ ne '.' && $_ ne '..' } readdir($handle);
    closedir($handle) or die "Cannot close renderer output directory: $!";
    return \@entries;
}

sub clear_directory {
    my @stack = ([undef, [stat('.')], cleanup_entries()]);
    while (@stack) {
        my ($directory, $identity, $entries) = @{$stack[-1]};
        unless (@$entries) {
            pop @stack;
            last unless @stack;
            sysopen(my $parent, '..', O_RDONLY | O_DIRECTORY | O_NOFOLLOW)
                or die "Cannot open renderer output parent: $!";
            my @parent = stat($parent) or die "Cannot inspect renderer output parent: $!";
            my $expected = $stack[-1][1];
            die "Renderer output parent changed"
                unless $parent[0] == $expected->[0] && $parent[1] == $expected->[1];
            chdir($parent) or die "Cannot enter renderer output parent: $!";
            rmdir($directory) or die "Cannot remove renderer output directory: $!";
            next;
        }
        my $entry = pop @$entries;
        my @entry = lstat($entry) or die "Cannot inspect renderer output for cleanup: $!";
        if (S_ISDIR($entry[2])) {
            my $handle;
            my $flags = O_RDONLY | O_DIRECTORY | O_NOFOLLOW;
            if (!sysopen($handle, $entry, $flags)) {
                chmod(0700, $entry) && sysopen($handle, $entry, $flags)
                    or die "Cannot open renderer output directory: $!";
            }
            my @opened = stat($handle) or die "Cannot inspect renderer output directory: $!";
            die "Renderer output directory changed"
                unless $opened[0] == $identity->[0] && $opened[1] == $entry[1];
            if (($opened[2] & 0700) != 0700) {
                chmod(0700, $handle) or die "Cannot make renderer output directory accessible: $!";
            }
            chdir($handle) or die "Cannot enter renderer output directory: $!";
            push @stack, [$entry, \@opened, cleanup_entries()];
        } else {
            unlink($entry) or die "Cannot remove renderer output file: $!";
        }
    }
}

if ($mode ne 'reset') {
find({ no_chdir => 1, wanted => sub {
    my $name = $File::Find::name;
    return if $name eq '.';
    my $path = substr($name, 2);
    my @before = lstat($name) or die "Cannot inspect renderer output: $!";
    if (S_ISDIR($before[2])) {
        print pack('CNQ>', 1, length($path), 0), $path or die "Cannot send output: $!";
        return;
    }
    die "Invalid renderer output entry" unless S_ISREG($before[2]) && $before[3] == 1;
    sysopen(my $file, $name, O_RDONLY | O_NOFOLLOW | O_NONBLOCK)
        or die "Cannot open renderer output: $!";
    my @opened = stat($file) or die "Cannot inspect renderer output: $!";
    die "Renderer output changed" unless S_ISREG($opened[2]) && $opened[3] == 1
        && $opened[0] == $before[0] && $opened[1] == $before[1];
    my $remaining = $opened[7];
    print pack('CNQ>', 2, length($path), $remaining), $path or die "Cannot send output: $!";
    while ($remaining > 0) {
        my $read = sysread($file, my $chunk, $remaining > 65536 ? 65536 : $remaining);
        die "Cannot read renderer output: $!" unless $read;
        print $chunk or die "Cannot send output: $!";
        $remaining -= $read;
    }
    close $file or die "Cannot close renderer output: $!";
}}, '.');
}
clear_directory() unless $mode eq 'tmpfs';
print pack('CNQ>', 0, 0, 0) or die "Cannot send output: $!";
close STDOUT or die "Cannot finish sending output: $!";

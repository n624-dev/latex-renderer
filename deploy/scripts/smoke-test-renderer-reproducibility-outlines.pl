#!/usr/bin/perl
use strict;
use warnings;
use JSON::PP qw(decode_json);

my $pdf = decode_json(do { local $/; <STDIN> });
my ($target) = @{$pdf->{outlines}};
die "Expected exactly one PDF outline titled Target\n"
  unless @{$pdf->{outlines}} == 1 && $target->{title} eq 'Target' && !@{$target->{kids}};

# Bookworm's qpdf 11 leaves destpageposfrom1 null for a named destination
# whose value is a dictionary. Newer versions unwrap the destination array.
my $destination = $target->{dest};
$destination = $destination->{'/D'} if ref($destination) eq 'HASH';
die "Expected the Target PDF outline to point to physical page 2\n"
  unless ref($destination) eq 'ARRAY' && defined $destination->[0]
    && grep { $_->{object} eq $destination->[0] && $_->{pageposfrom1} == 2 } @{$pdf->{pages}};

print "Outline: Target -> page 2\n";

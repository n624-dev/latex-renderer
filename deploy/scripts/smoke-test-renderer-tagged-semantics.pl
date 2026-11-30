#!/usr/bin/perl
use strict;
use warnings;
use JSON::PP qw(decode_json);

my $pdf = decode_json(do { local $/; <STDIN> });
my $objects = $pdf->{qpdf}[1];
die "Expected qpdf JSON v2 object data\n" unless ref($objects) eq 'HASH';

sub pdf_value {
  my ($value) = @_;
  return $value unless defined $value && !ref($value) && $value =~ /\A\d+ \d+ R\z/;
  my $object = $objects->{"obj:$value"};
  return $object ? $object->{value} : undef;
}

my $trailer = $objects->{trailer}{value} // {};
my $catalog = pdf_value($trailer->{'/Root'}) // {};
my $root = pdf_value($catalog->{'/StructTreeRoot'});
die "Expected the PDF catalog to reference a structure tree\n"
  unless ref($root) eq 'HASH' && defined $root->{'/K'};

my $legacy_role_map = pdf_value($root->{'/RoleMap'});

sub standard_role {
  my ($role, $namespace_ref) = @_;
  my %visited;
  while (defined $role && !ref($role) && $role =~ m{\A/}) {
    return if $visited{join ' ', $role, $namespace_ref // ''}++;
    my $role_map = $legacy_role_map;
    if (defined $namespace_ref) {
      my $namespace = pdf_value($namespace_ref);
      return unless ref($namespace) eq 'HASH';
      $role_map = pdf_value($namespace->{'/RoleMapNS'});
    }
    my $mapped = ref($role_map) eq 'HASH' ? pdf_value($role_map->{$role}) : undef;
    return $role unless defined $mapped;

    # PDF 2.0 can map a custom role to a name in another namespace.
    # LaTeX uses this for section-heading -> H1 and enumerate -> L.
    ($role, $namespace_ref) = ref($mapped) eq 'ARRAY' ? @$mapped : ($mapped, undef);
  }
  return;
}

my (%visited, %roles);
my @children = ($root->{'/K'});
while (@children) {
  my $child = pop @children;
  next if defined $child && !ref($child) && $visited{$child}++;
  my $element = pdf_value($child);
  if (ref($element) eq 'ARRAY') {
    push @children, @$element;
  } elsif (ref($element) eq 'HASH' && ($element->{'/Type'} // '/StructElem') eq '/StructElem') {
    my $role = standard_role($element->{'/S'}, $element->{'/NS'});
    $roles{$role} = 1 if defined $role;
    push @children, $element->{'/K'} if defined $element->{'/K'};
  }
}

my @missing = grep { !$roles{"/$_"} } qw(H1 L Figure Table TH Formula math mfrac msub msup mtable);
push @missing, 'msubsup or munderover' unless $roles{'/msubsup'} || $roles{'/munderover'};
die "Missing PDF structure roles: @missing\n" if @missing;

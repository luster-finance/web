# stack.pl <tid> <samples>: stops one thread for a moment, reads its registers, walks its frame pointers and prints each
# frame as module+offset. A frame of JavaScript also gets its function, script and source range. Linux, x86_64 and aarch64.
use strict;
my ($tid, $n) = @ARGV; $tid += 0;
chomp(my $arch = `uname -m`);
my $arm = $arch eq "aarch64";
my ($PTRACE, $WAIT_ALL, $REGS) = ($arm ? 117 : 101, 0x40000000, $arm ? 272 : 216);
my @maps;
open my $m, "<", "/proc/$tid/maps" or die "maps $!";
while (<$m>) { push @maps, [hex $1, hex $2, $3, hex $4, $5] if /^(\w+)-(\w+) (\S+) (\w+) \S+ \S+\s*(.*)$/ }
sub where {
  my $a = shift;
  for (@maps) {
    next unless $a >= $_->[0] && $a < $_->[1];
    (my $f = $_->[4]) =~ s{.*/}{};
    return $f eq "" || $f =~ /^\[|JIT|dev.zero/ ? "generated($_->[2])" : sprintf "%s+0x%x", $f, $a - $_->[0] + $_->[3];
  }
  sprintf "?0x%x", $a;
}
open my $mem, "<:raw", "/proc/$tid/mem" or die "mem $!";
sub bytes { my ($at, $size) = @_; my $b = ""; return "" if $at < 0x10000 || $at > 0x0000ffffffffffff; sysseek $mem, $at, 0 or return ""; (sysread($mem, $b, $size) // 0) == $size ? $b : "" }
sub u64 { my $b = bytes($_[0], 8); $b eq "" ? 0 : unpack "Q", $b }
# The layouts of WebKit 27.2 on 64 bits, found from a page with known names. The self-test fails when they change.
sub text {
  my $b = bytes($_[0], 20) or return "";
  my (undef, undef, $data, $length) = unpack "VVQV", $b;
  return "" if !$length || $length > 300;
  my $t = bytes($data, $length); $t =~ /^[\x20-\x7e]+$/ ? $t : "";
}
sub script {
  my $callee = u64($_[0] + 24); return "" if !$callee || $callee & 7;
  my $held = u64($callee + 24);
  # A function with rare data keeps its executable there.
  for my $exec ($held & 1 ? map { u64(($held & ~7) + 8 * $_) } 1 .. 24 : $held) {
    next if !$exec || $exec & 7;
    my $url = text(u64(u64($exec + 40) + 24)); next unless $url =~ /^[a-z]+:/;
    my ($from, $to) = unpack "VV", bytes($exec + 48, 8);
    return sprintf "{JS %s %s:%d-%d}", text(u64(u64($exec + 80) + 56)) || "(no name)", $url, $from, $to;
  }
  "";
}
syscall($PTRACE, 0x4206, $tid, 0, 0) == 0 or die "seize $!";
my %seen;
for (1 .. $n) {
  syscall $PTRACE, 0x4207, $tid, 0, 0; waitpid $tid, $WAIT_ALL;
  my $r = "\0" x $REGS; my $iov = pack "QQ", unpack("Q", pack "P", $r), $REGS;
  syscall $PTRACE, 0x4204, $tid, 1, $iov;
  my @g = unpack "Q*", $r;
  my ($fp, $pc) = $arm ? @g[29, 32] : @g[4, 16];
  my @s = (where($pc) . script($fp));
  for (1 .. 80) {
    last unless $fp && !($fp & 7);
    my ($next, $ret) = (u64($fp), u64($fp + 8) & 0x0000ffffffffffff);
    last unless $ret;
    push @s, where($ret) . ($next > $fp ? script($next) : ""); last if $next <= $fp; $fp = $next;
  }
  $seen{join " < ", @s}++; syscall $PTRACE, 7, $tid, 0, 0; select undef, undef, undef, 0.05;
}
syscall $PTRACE, 17, $tid, 0, 0;
print "$seen{$_}x $_\n" for sort { $seen{$b} <=> $seen{$a} } keys %seen;

module stats
  implicit none
  private
  public :: summary, summarize
  type :: summary
    integer :: n = 0
    real(8) :: mean = 0, stddev = 0
  end type summary
contains
  function summarize(v) result(s)
    real(8), intent(in) :: v(:)
    type(summary) :: s
    s%n = size(v)
    s%mean = sum(v) / s%n
    s%stddev = sqrt(sum((v - s%mean)**2) / s%n)
  end function summarize
end module stats

program main
  use stats
  implicit none
  real(8), allocatable :: a(:)
  integer, allocatable :: m(:,:)
  character(len=:), allocatable :: label
  character(len=16) :: buf
  type(summary) :: s
  integer :: n, i, j
  read (*, *) n
  allocate (a(n))
  read (*, *) (a(i), i = 1, n)
  s = summarize(a)
  write (*, '(A,I0,A,F0.4,A,ES12.5)') 'n=', s%n, ' mean=', s%mean, ' sd=', s%stddev
  a = [a, 2 * a]
  write (*, '(*(F6.1))') a
  allocate (m(3, 3))
  m = reshape([(i, i = 1, 9)], [3, 3])
  m = matmul(m, transpose(m))
  do i = 1, 3
    write (*, '(3I5)') (m(i, j), j = 1, 3)
  end do
  write (buf, '(I5.3,1X,L1)') 42, allocated(a)
  label = 'internal:' // trim(adjustl(buf))
  print *, label, len(label)
  print '(A,F10.6)', 'pi=', 4 * atan(1.0d0)
  deallocate (a, m)
end program main

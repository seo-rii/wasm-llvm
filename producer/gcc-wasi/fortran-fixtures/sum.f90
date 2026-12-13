program sum_stdin
  implicit none
  integer :: x, ios
  integer(8) :: total
  total = 0
  do
    read(*, *, iostat=ios) x
    if (ios /= 0) exit
    total = total + x
  end do
  print '(I0)', total
end program sum_stdin

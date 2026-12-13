program matmul_library
  implicit none
  integer :: n, i
  real(8), allocatable :: a(:,:), b(:,:)
  read (*, *) n
  allocate (a(n, n))
  a = 1
  do i = 1, n
    a(i, i) = 2
  end do
  b = matmul(a, a)
  print '(F0.1,1X,F0.1)', b(1, 1), sum(b)
end program
